import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { generateDailyOrderTasks } from '@/lib/order-guide-engine';
import { calculateSuggestedQty } from '@/lib/order-guide-utils';
import { format } from 'date-fns';

/**
 * GET /api/daily-orders
 * Returns today's (or a given date's) order tasks grouped by category.
 * Access: Owner, Manager
 *
 * Query params:
 *   date        — 'YYYY-MM-DD' (defaults to today)
 *   category_id — filter to one category
 *   status      — filter by order_status
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requireRole('owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const date = searchParams.get('date');
        const categoryId = searchParams.get('category_id');
        const status = searchParams.get('status');
        const shiftIdParam = searchParams.get('shift_id');

        const supabase = await createClient();

        // 1. Resolve business timezone and target date
        const { getBusinessTimezone } = await import('@/lib/auth');
        const { getDateInTimezone } = await import('@/lib/timezone-utils');

        const timezone = await getBusinessTimezone(authUser.business_id);
        const todayStr = getDateInTimezone(new Date().toISOString(), timezone);
        const targetDate = (date && date !== 'all' && date !== '') ? date : todayStr;

        // 2. Fetch all published shifts for this date to determine which have ordering checklists
        const { data: dateShifts } = await supabase
            .from('Shift')
            .select('shift_id')
            .eq('business_id', authUser.business_id)
            .or(`shift_date.eq.${targetDate},shift_date.eq.${targetDate}T00:00:00`)
            .eq('shift_status', 'published');

        const dateShiftIds = (dateShifts ?? []).map((s: any) => s.shift_id);

        let shiftsWithOrders: any[] = [];
        if (dateShiftIds.length > 0) {
            const { data: shiftsWithEmployees } = await supabase
                .from('Shift')
                .select(`
                    shift_id,
                    Employee(first_name, last_name)
                `)
                .in('shift_id', dateShiftIds);

            if (shiftsWithEmployees && shiftsWithEmployees.length > 0) {
                const { data: orderChecklistItems } = await supabase
                    .from('ShiftChecklistItem')
                    .select('shift_id')
                    .in('shift_id', dateShiftIds)
                    .like('task_text', 'Order %');

                const activeShiftIds = new Set(orderChecklistItems?.map((item: any) => item.shift_id) || []);
                shiftsWithOrders = shiftsWithEmployees
                    .filter((s: any) => activeShiftIds.has(s.shift_id))
                    .map((s: any) => {
                        const emp = s.Employee as any;
                        const name = emp ? `${emp.first_name} ${emp.last_name}` : 'Unassigned Shift';
                        return {
                            shift_id: s.shift_id,
                            employee_name: name
                        };
                    });
            }
        }

        // Auto-generate daily order tasks on GET if they don't exist yet for this date
        // and we have published shifts with ordering checklists assigned
        if (shiftsWithOrders.length > 0) {
            const { count, error: countError } = await supabase
                .from('DailyOrderTask')
                .select('*', { count: 'exact', head: true })
                .eq('business_id', authUser.business_id)
                .eq('order_date', targetDate);

            if (!countError && (count === null || count === 0)) {
                console.log(`[daily-orders GET] Auto-generating daily tasks for date ${targetDate}`);
                await generateDailyOrderTasks(authUser.business_id, targetDate, supabase);
            }
        }

        // 3. Construct base query for DailyOrderTask
        let query = supabase
            .from('DailyOrderTask')
            .select(`
                *,
                category:OrderCategory(
                    category_id, category_name, cutoff_time, sort_order, responsible_role,
                    supplier:OrderSupplier(supplier_id, supplier_name, phone, portal_url, ordering_method)
                ),
                item:OrderGuideItem(
                    item_id, product_name, product_code, is_priority, unit,
                    min_stock_qty, max_stock_qty, default_order_qty,
                    ordering_method, ordering_instruction, comment,
                    supplier:OrderSupplier(supplier_id, supplier_name, phone, portal_url, ordering_method)
                ),
                ordered_by_user:ordered_by(user_id, first_name, last_name)
            `)
            .eq('business_id', authUser.business_id)
            .order('category_id', { ascending: true });

        if (date && date !== 'all' && date !== '') {
            query = query.eq('order_date', date);
        }

        // 4. Resolve shift_id filtering & Clock out check for employees
        const assignedCategoryNames = new Set<string>();
        if (authUser.role === 'employee') {
            let employeeShift: any = null;

            if (shiftIdParam) {
                const { data: specificShift } = await supabase
                    .from('Shift')
                    .select('shift_id, start_time, end_time')
                    .eq('shift_id', shiftIdParam)
                    .eq('employee_id', authUser.employee_id)
                    .eq('shift_status', 'published')
                    .maybeSingle();
                
                employeeShift = specificShift;
            }

            if (!employeeShift) {
                const { resolveActiveOrClosestShift } = await import('@/lib/shift-utils');
                // Map list of shifts on this date for this employee
                const { data: employeeShifts } = await supabase
                    .from('Shift')
                    .select('shift_id, start_time, end_time')
                    .eq('employee_id', authUser.employee_id)
                    .or(`shift_date.eq.${targetDate},shift_date.eq.${targetDate}T00:00:00`)
                    .eq('shift_status', 'published');

                employeeShift = resolveActiveOrClosestShift(employeeShifts || [], timezone);
            }

            // Fetch the checklist items for this shift to extract assigned ordering categories
            const { data: shiftChecklist } = await supabase
                .from('ShiftChecklistItem')
                .select('task_text')
                .eq('shift_id', employeeShift.shift_id)
                .like('task_text', 'Order %');

            if (!shiftChecklist || shiftChecklist.length === 0) {
                if (categoryId) {
                    return errorResponse('Access Denied: You are not assigned to ordering tasks on this date.', 403);
                }
                return successResponse({ date: date, tasks: [], grouped: [], shifts: shiftsWithOrders });
            }

            shiftChecklist.forEach((item: any) => {
                const text = item.task_text.trim();
                if (text.toLowerCase().startsWith('order ')) {
                    assignedCategoryNames.add(text.substring(6).trim().toLowerCase());
                }
            });

            // Check if employee is clocked out
            const { data: lastLog } = await supabase
                .from('AttendanceLog')
                .select('event_type')
                .eq('employee_id', authUser.employee_id)
                .order('timestamp', { ascending: false })
                .limit(1)
                .maybeSingle();

            const isClockedOut = lastLog && lastLog.event_type === 'CLOCK_OUT';
            if (isClockedOut) {
                if (categoryId) {
                    return errorResponse('Access Denied: You have clocked out and cannot access ordering tasks.', 403);
                }
                return successResponse({ date: date, tasks: [], grouped: [], shifts: shiftsWithOrders });
            }
        }

        // We always query shared DailyOrderTask records (shift_id IS NULL)
        query = query.is('shift_id', null);

        if (categoryId) {
            query = query.eq('category_id', categoryId);
        }
        if (status) query = query.eq('order_status', status);

        let { data: tasks, error } = await query;
        if (error) return errorResponse(error.message, 400);

        // Resolve supplier info dynamically from item or category default,
        // and filter Liquor tasks for managers without permission
        const resolvedTasks = (tasks ?? []).map((t: any) => {
            const itemSupplier = (t.item as any)?.supplier;
            const categorySupplier = (t.category as any)?.supplier;
            const supplier = itemSupplier || categorySupplier || null;
            return {
                ...t,
                supplier
            };
        });

        const filteredTasks = resolvedTasks.filter((t: any) => {
            const catName = (t.category as any)?.category_name ?? '';
            const catNameLower = catName.toLowerCase().trim();

            if (authUser.role === 'employee' && !assignedCategoryNames.has(catNameLower)) {
                return false;
            }

            if (catNameLower.includes('liquor')) {
                if (authUser.role !== 'owner' && !authUser.can_order_liquor) {
                    return false;
                }
            }

            const respRole = (t.category as any)?.responsible_role ?? 'employee';
            if (respRole === 'owner') {
                return authUser.role === 'owner';
            }
            if (respRole === 'manager') {
                return authUser.role === 'owner' || authUser.role === 'manager';
            }
            return true;
        });

        // Group by category for the UI
        const grouped = groupByCategory(filteredTasks);

        let doneCategoryNames: string[] = [];
        if (dateShiftIds.length > 0) {
            const { data: checklistItems } = await supabase
                .from('ShiftChecklistItem')
                .select('task_text, status')
                .in('shift_id', dateShiftIds)
                .eq('status', 'done');

            if (checklistItems) {
                doneCategoryNames = checklistItems
                    .map((item: { task_text: string; }) => {
                        const text = item.task_text.trim();
                        if (text.toLowerCase().startsWith('order ')) {
                            return text.substring(6).trim().toLowerCase();
                        }
                        return '';
                    })
                    .filter(Boolean);
            }
        }

        let isFinalized = false;
        if (categoryId) {
            const matchedCategory = grouped.find((c: any) => c.category_id === categoryId);
            if (matchedCategory) {
                const catNameLower = matchedCategory.category_name.toLowerCase().trim();
                isFinalized = doneCategoryNames.includes(catNameLower);
            }
        }

        const groupedWithFinalized = grouped.map((g: any) => {
            const catNameLower = g.category_name.toLowerCase().trim();
            return {
                ...g,
                is_finalized: doneCategoryNames.includes(catNameLower)
            };
        });

        return successResponse({
            date: date,
            tasks: filteredTasks,
            grouped: groupedWithFinalized,
            is_finalized: isFinalized,
            shifts: shiftsWithOrders,
            default_shift_id: null
        });
    } catch (err) {
        console.error('[daily-orders GET]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/daily-orders
 * Generate today's order tasks for the business.
 * Can be triggered by a manager manually or by the clock-in handler.
 * Idempotent — safe to call multiple times.
 * Access: Owner, Manager
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requireRole('owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json().catch(() => ({}));
        const date = body.date ?? format(new Date(), 'yyyy-MM-dd');
        const shiftId = body.shift_id ?? undefined;
        const forceCategoryIds: string[] = Array.isArray(body.force_category_ids)
            ? body.force_category_ids
            : [];

        const supabase = await createClient();
        const result = await generateDailyOrderTasks(
            authUser.business_id,
            date,
            supabase,
            shiftId,
            authUser.user_id,
            forceCategoryIds.length > 0 ? forceCategoryIds : undefined
        );

        return successResponse(result, `Generated ${result.created} task(s) for ${date}`);
    } catch (err) {
        console.error('[daily-orders POST]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/daily-orders
 * Delete all generated DailyOrderTask rows for a given date.
 * Access: Owner, Manager
 *
 * Query params:
 *   date — 'YYYY-MM-DD' (defaults to today)
 */
export async function DELETE(request: NextRequest) {
    try {
        const authUser = await requireRole('owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const date = searchParams.get('date') ?? format(new Date(), 'yyyy-MM-dd');

        const supabase = await createClient();

        const categoryIdsParam = searchParams.get('category_ids');
        const categoryIds = categoryIdsParam ? categoryIdsParam.split(',') : null;

        // Delete associated ShiftChecklistItem tasks of category "ordering" on the target date/shifts
        let categoryQuery = supabase
            .from('OrderCategory')
            .select('category_name')
            .eq('business_id', authUser.business_id);

        if (categoryIds && categoryIds.length > 0) {
            categoryQuery = categoryQuery.in('category_id', categoryIds);
        }

        const { data: categories } = await categoryQuery;

        if (categories && categories.length > 0) {
            const taskTexts = categories.map((c: any) => `Order ${c.category_name}`);
            if (date && date !== 'all') {
                const { data: shifts } = await supabase
                    .from('Shift')
                    .select('shift_id')
                    .eq('business_id', authUser.business_id)
                    .or(`shift_date.eq.${date},shift_date.eq.${date}T00:00:00`);

                if (shifts && shifts.length > 0) {
                    const shiftIds = shifts.map((s: any) => s.shift_id);
                    await supabase
                        .from('ShiftChecklistItem')
                        .delete()
                        .in('shift_id', shiftIds)
                        .in('task_text', taskTexts);
                }
            } else {
                await supabase
                    .from('ShiftChecklistItem')
                    .delete()
                    .eq('business_id', authUser.business_id)
                    .in('task_text', taskTexts);
            }
        }

        let query = supabase
            .from('DailyOrderTask')
            .delete()
            .eq('business_id', authUser.business_id);

        if (date && date !== 'all') {
            query = query.eq('order_date', date);
        }

        if (categoryIds && categoryIds.length > 0) {
            query = query.in('category_id', categoryIds);
        }

        const { error } = await query;

        if (error) return errorResponse(error.message, 400);

        return successResponse(null, date === 'all' ? 'Deleted all ordering tasks' : `Deleted all ordering tasks for ${date}`);
    } catch (err) {
        console.error('[daily-orders DELETE]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * PUT /api/daily-orders
 * Reset/clear checklist items inputs (stock qty, suggested, final qty) for a category and date.
 * Access: Owner, Manager, Employee
 *
 * Body:
 * {
 *   "date": "YYYY-MM-DD",
 *   "category_id": "uuid",
 *   "shift_id": "uuid" (optional)
 * }
 */
export async function PUT(request: NextRequest) {
    try {
        const authUser = await requireRole('owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json().catch(() => ({}));
        const date = body.date;
        const categoryId = body.category_id;
        const shiftId = body.shift_id;

        if (!date || !categoryId) {
            return errorResponse('Missing required fields: date, category_id', 400);
        }

        const supabase = await createClient();
        
        let updateQuery = supabase
            .from('DailyOrderTask')
            .update({
                current_stock_qty: null,
                final_qty: null,
                suggested_qty: null,
                stock_status: 'not_checked',
                order_status: 'pending',
                ordered_by: null,
                ordered_at: null,
                comment_reason: null,
                order_reference: null
            })
            .eq('business_id', authUser.business_id)
            .eq('category_id', categoryId);

        if (date !== 'all') {
            updateQuery = updateQuery.eq('order_date', date);
        }
        
        if (shiftId) {
            updateQuery = updateQuery.eq('shift_id', shiftId);
        }

        const { error } = await updateQuery;
        if (error) return errorResponse(error.message, 400);

        return successResponse(null, 'Category order tasks reset successfully');
    } catch (err) {
        console.error('[daily-orders PUT]', err);
        return errorResponse('Internal server error', 500);
    }
}

// ── Helper ────────────────────────────────────────────────────

function groupByCategory(tasks: any[]) {
    const map: Record<string, {
        category_id: string;
        category_name: string;
        cutoff_time: string | null;
        sort_order: number;
        responsible_role: string;
        tasks: any[];
        stats: { pending: number; ordered: number; not_required: number; issue: number };
    }> = {};

    for (const task of tasks) {
        const cat = task.category ?? {};
        const catId = cat.category_id ?? task.category_id;
        const catName = cat.category_name ?? 'Unknown';

        if (!map[catId]) {
            map[catId] = {
                category_id: catId,
                category_name: catName,
                cutoff_time: cat.cutoff_time ?? null,
                sort_order: cat.sort_order ?? 0,
                responsible_role: cat.responsible_role ?? 'employee',
                tasks: [],
                stats: { pending: 0, ordered: 0, not_required: 0, issue: 0 },
            };
        }
        map[catId].tasks.push(task);
        const s = task.order_status as string;
        if (s in map[catId].stats) (map[catId].stats as any)[s]++;
    }

    return Object.values(map).sort((a, b) => a.sort_order - b.sort_order);
}
