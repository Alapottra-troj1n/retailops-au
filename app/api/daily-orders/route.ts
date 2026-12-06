import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
// Order-task sync ticks the task on every shift of that day, including
// colleagues' — which RLS (migration 044) hides from a staff session.
// It runs after this route's own authorisation, scoped by shift ids read
// for the caller's business.
import { createAdminClient } from '@/lib/supabase/admin';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { format } from 'date-fns';
import { requiresOrderShift } from '@/lib/order-guide-engine';

/**
 * GET /api/daily-orders
 * Returns today's (or a given date's) order tasks grouped by category.
 * Access: Owner, Manager, Employee
 *
 * Query params:
 *   date        — 'YYYY-MM-DD' (defaults to today)
 *   category_id — filter to one category
 *   status      — filter by order_status
 *   manual      — '1' to open category_id as a MANUAL order: a category that
 *                 is not a task on the caller's shift (lib/orders/manual-order.ts).
 *                 Needs shift_id to be the caller's own shift today.
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('orders', 'read', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const date = searchParams.get('date');
        const categoryId = searchParams.get('category_id');
        const status = searchParams.get('status');
        const shiftIdParam = searchParams.get('shift_id');
        const manual = searchParams.get('manual') === '1';
        // Set once a manual order of category_id has been checked and allowed.
        let manualCategoryId: string | null = null;

        const supabase = await createClient();

        // 1. Resolve business timezone and target date
        const { getBusinessTimezone } = await import('@/lib/auth');
        const { getDateInTimezone } = await import('@/lib/timezone-utils');

        const timezone = await getBusinessTimezone(authUser.business_id);
        const todayStr = getDateInTimezone(new Date().toISOString(), timezone);
        const targetDate = (date && date !== 'all' && date !== '') ? date : todayStr;

        // 2. Fetch all published shifts for this date to check ordering responsibility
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

        // 3. Resolve shift checklist assigned ordering categories for employee check
        const assignedCategoriesMap = new Map<string, { proof_image_required: boolean, proof_image_url: string | null }>();
        const assignedCategoryNames = new Set<string>();
        // Everyone but the owner orders against their own published shift —
        // the same rule the confirmation (POST /api/order-reports) enforces, so
        // a custom-role or supervisor user is not shown an order they could
        // not confirm (ROSTER_AUDIT.md 9.24).
        const shiftGated = requiresOrderShift(authUser.role);
        if (shiftGated) {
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
                const { data: employeeShifts } = await supabase
                    .from('Shift')
                    .select('shift_id, start_time, end_time')
                    .eq('employee_id', authUser.employee_id)
                    .or(`shift_date.eq.${targetDate},shift_date.eq.${targetDate}T00:00:00`)
                    .eq('shift_status', 'published');

                employeeShift = resolveActiveOrClosestShift(employeeShifts || [], timezone);
            }

            if (employeeShift) {
                const { data: shiftChecklist } = await supabase
                    .from('ShiftChecklistItem')
                    .select('task_text, source_item_id, order_category_id, proof_image_required, proof_image_url')
                    .eq('shift_id', employeeShift.shift_id);

                if (shiftChecklist) {
                    const sourceItemIds = [...new Set(shiftChecklist.map((item: any) => item.source_item_id).filter(Boolean))];
                    
                    const { data: templateItems } = sourceItemIds.length > 0
                        ? await supabase
                            .from('ChecklistTemplateItem')
                            .select('item_id, instructions')
                            .in('item_id', sourceItemIds)
                        : { data: [] };

                    const itemCategoryMap = new Map<string, string>();
                    templateItems?.forEach((item: any) => {
                        const match = item.instructions?.match(/\[category_id:([a-f0-9\-]+)\]/i);
                        if (match) {
                            itemCategoryMap.set(item.item_id, match[1]);
                        }
                    });

                    const { data: allCategories } = await supabase
                        .from('OrderCategory')
                        .select('category_id, category_name')
                        .eq('business_id', authUser.business_id)
                        .eq('is_active', true)
                        .eq('is_archived', false);

                    const categoriesMap = new Map<string, string>();
                    allCategories?.forEach((c: any) => {
                        categoriesMap.set(c.category_id, c.category_name.toLowerCase().trim());
                    });

                    shiftChecklist.forEach((item: any) => {
                        const text = item.task_text.trim();
                        // The durable link first (migration 002): it survives a
                        // rename and custom task wording.
                        let targetCatId: string | null =
                            item.order_category_id && categoriesMap.has(item.order_category_id) ? item.order_category_id : null;

                        if (targetCatId) {
                            assignedCategoriesMap.set(targetCatId, {
                                proof_image_required: !!item.proof_image_required,
                                proof_image_url: item.proof_image_url || null
                            });
                            assignedCategoryNames.add(categoriesMap.get(targetCatId)!);
                            return;
                        }

                        if (item.source_item_id) {
                            const catId = itemCategoryMap.get(item.source_item_id);
                            if (catId) {
                                targetCatId = catId;
                            }
                        }

                        if (!targetCatId && text.toLowerCase().startsWith('order ')) {
                            const catName = text.substring(6).trim().toLowerCase();
                            const matchedCat = allCategories?.find((c: any) => c.category_name.toLowerCase().trim() === catName);
                            if (matchedCat) {
                                targetCatId = matchedCat.category_id;
                            }
                        }

                        if (targetCatId) {
                            assignedCategoriesMap.set(targetCatId, {
                                proof_image_required: !!item.proof_image_required,
                                proof_image_url: item.proof_image_url || null
                            });
                        }

                        if (item.source_item_id) {
                            const catId = itemCategoryMap.get(item.source_item_id);
                            if (catId) {
                                const catName = categoriesMap.get(catId);
                                if (catName) {
                                    assignedCategoryNames.add(catName);
                                    return;
                                }
                            }
                        }

                        if (text.toLowerCase().startsWith('order ')) {
                            assignedCategoryNames.add(text.substring(6).trim().toLowerCase());
                        }
                    });
                }
            }

            // A manual order: checked by the same rule the confirmation applies,
            // so this screen only opens an order that could then be confirmed.
            // The shift must be the caller's own, resolved above.
            if (manual && categoryId) {
                const { data: manualCat } = await supabase
                    .from('OrderCategory')
                    .select('category_id, category_name, responsible_role')
                    .eq('business_id', authUser.business_id)
                    .eq('category_id', categoryId)
                    .eq('is_active', true)
                    .eq('is_archived', false)
                    .maybeSingle();
                const { manualOrderProblem } = await import('@/lib/orders/manual-order');
                const ownShiftId = employeeShift && employeeShift.shift_id === shiftIdParam ? shiftIdParam : null;
                const problem = manualCat
                    ? await manualOrderProblem(createAdminClient(), {
                        user: authUser,
                        businessId: authUser.business_id,
                        shiftId: ownShiftId,
                        date: targetDate,
                        today: todayStr,
                        category: manualCat,
                    })
                    : 'Order category not found.';
                if (problem) return errorResponse(problem, 403);
                manualCategoryId = categoryId;
            }

            if (assignedCategoryNames.size === 0 && !manualCategoryId) {
                if (categoryId) {
                    return errorResponse('Access Denied: You are not assigned to ordering tasks on this date.', 403);
                }
                return successResponse({ date: targetDate, tasks: [], grouped: [], shifts: shiftsWithOrders, is_finalized: false });
            }

            // Check if employee is clocked out on the target date
            const { createBusinessTimestamp } = await import('@/lib/timezone-utils');
            const targetStart = createBusinessTimestamp(targetDate, '00:00', timezone);
            const targetEnd = createBusinessTimestamp(targetDate, '23:59', timezone).replace(':00.000Z', ':59.999Z');

            const { data: lastLog } = await supabase
                .from('AttendanceLog')
                .select('event_type')
                .eq('employee_id', authUser.employee_id)
                .gte('timestamp', targetStart)
                .lte('timestamp', targetEnd)
                .order('timestamp', { ascending: false })
                .limit(1)
                .maybeSingle();

            const isClockedOut = lastLog && lastLog.event_type === 'CLOCK_OUT';
            if (isClockedOut) {
                if (categoryId) {
                    return errorResponse('Access Denied: You have clocked out and cannot access ordering tasks.', 403);
                }
                return successResponse({ date: targetDate, tasks: [], grouped: [], shifts: shiftsWithOrders, is_finalized: false });
            }
        }

        // 4. Fetch active categories
        let categoriesQuery = supabase
            .from('OrderCategory')
            .select(`
                category_id,
                category_name,
                order_days,
                default_supplier_id,
                cutoff_time,
                responsible_role,
                sort_order,
                is_active,
                is_archived,
                supplier:OrderSupplier(supplier_id, supplier_name, phone, portal_url, ordering_method)
            `)
            .eq('business_id', authUser.business_id)
            .eq('is_active', true)
            .eq('is_archived', false);

        if (categoryId) {
            categoriesQuery = categoriesQuery.eq('category_id', categoryId);
        }

        const { data: categories, error: categoriesError } = await categoriesQuery;
        if (categoriesError) return errorResponse(categoriesError.message, 400);

        const categoryIds = (categories ?? []).map((c: any) => c.category_id);
        if (categoryIds.length === 0) {
            return successResponse({ date: targetDate, tasks: [], grouped: [], is_finalized: false, shifts: shiftsWithOrders });
        }

        // 5. Fetch guide items (active products) for these categories
        const { data: guideItems, error: itemsError } = await supabase
            .from('OrderGuideItem')
            .select(`
                item_id,
                category_id,
                supplier_id,
                product_name,
                product_code,
                is_priority,
                min_stock_qty,
                max_stock_qty,
                default_order_qty,
                unit,
                ordering_method,
                ordering_instruction,
                comment,
                is_active,
                sort_order,
                supplier:OrderSupplier(supplier_id, supplier_name, phone, portal_url, ordering_method)
            `)
            .in('category_id', categoryIds)
            .eq('business_id', authUser.business_id)
            .eq('is_active', true);

        if (itemsError) return errorResponse(itemsError.message, 400);

        // 6. Fetch DailyOrderTask drafts
        const { data: drafts, error: draftsError } = await supabase
            .from('DailyOrderTask')
            .select('*')
            .eq('business_id', authUser.business_id)
            .eq('order_date', targetDate)
            .in('category_id', categoryIds);

        if (draftsError) return errorResponse(draftsError.message, 400);

        // 7. Fetch finalized reports.
        //
        //    Reads the OrderReport table (migration 001). This used to scan
        //    AuditLog rows with table_name = 'OrderReport', from when the audit
        //    log doubled as the store of record. The write moved to OrderReport
        //    in d7a49ef and the audit write became best-effort — so continuing to
        //    read AuditLog here fed this screen from the write that is allowed to
        //    fail, while the clock-out gate read the authoritative table. A lost
        //    audit row would have shown "not finalized" for an order the gate
        //    already counted as done.
        //
        //    Filtering is now done by the database rather than in memory. The
        //    unique index (business_id, category_id, order_date, shift_id,
        //    is_manual) — migration 067 — means at most one task order and one
        //    manual order per category; the loop below keeps the kind asked for.
        //
        //    Shift semantics are unchanged: a report matches only the exact shift
        //    it was confirmed against, and an unscoped view matches only unscoped
        //    reports.
        let reportsQuery = supabase
            .from('OrderReport')
            .select('report_id, category_id, shift_id, confirmed_by, confirmed_at, payload')
            .eq('business_id', authUser.business_id)
            .eq('order_date', targetDate)
            .in('category_id', categoryIds);

        reportsQuery = shiftIdParam
            ? reportsQuery.eq('shift_id', shiftIdParam)
            : reportsQuery.is('shift_id', null);

        const { data: orderReports, error: reportsError } = await reportsQuery;

        if (reportsError) return errorResponse(reportsError.message, 400);

        // A manual order and a task order of the same category are separate
        // records (migration 067). The manual screen shows the manual one; the
        // shift's task screen shows the task one.
        const wantManual = !!manualCategoryId;
        const reportsMap: Record<string, any> = {};
        for (const report of orderReports ?? []) {
            if (((report.payload as any)?.manual === true) !== wantManual) continue;
            reportsMap[report.category_id] = {
                logId: report.report_id,
                confirmedAt: report.confirmed_at,
                confirmedBy: report.confirmed_by,
                payload: report.payload || {}
            };
        }

        const draftUserIds = (drafts ?? []).map((d: any) => d.ordered_by).filter(Boolean);
        const reportUserIds = Object.values(reportsMap).map((r: any) => r.confirmedBy).filter(Boolean);
        const allUserIds = [...new Set([...draftUserIds, ...reportUserIds])];

        const usersMap: Record<string, { first_name: string; last_name: string; role: string }> = {};
        if (allUserIds.length > 0) {
            const { data: users } = await supabase
                .from('User')
                .select('user_id, first_name, last_name, role')
                .in('user_id', allUserIds);

            if (users) {
                users.forEach((u: any) => {
                    usersMap[u.user_id] = {
                        first_name: u.first_name,
                        last_name: u.last_name,
                        role: u.role
                    };
                });
            }

            // Query Employee table for any missing plain employees
            const missingUserIds = allUserIds.filter(id => !usersMap[id]);
            if (missingUserIds.length > 0) {
                const { data: employees } = await supabase
                    .from('Employee')
                    .select('user_id, first_name, last_name, role')
                    .in('user_id', missingUserIds);

                if (employees) {
                    employees.forEach((e: any) => {
                        if (e.user_id) {
                            usersMap[e.user_id] = {
                                first_name: e.first_name || '',
                                last_name: e.last_name || '',
                                role: e.role || 'employee'
                            };
                        }
                    });
                }
            }
        }

        // 8. Build dynamic lists in memory
        const allTasks: any[] = [];
        const groupedResults: any[] = [];
        let isSingleCategoryFinalized = false;

        for (const cat of categories ?? []) {
            const catNameLower = cat.category_name.toLowerCase().trim();

            // Shift filter: only the categories on the person's shift, plus
            // the one being ordered manually
            if (shiftGated && !assignedCategoryNames.has(catNameLower) && cat.category_id !== manualCategoryId) {
                continue;
            }

            // Liquor permission check
            if (catNameLower.includes('liquor')) {
                if (authUser.role !== 'owner' && !authUser.can_order_liquor) {
                    continue;
                }
            }

            // Responsible role check
            const respRole = cat.responsible_role ?? 'employee';
            if (respRole === 'owner' && authUser.role !== 'owner') {
                continue;
            }
            if (respRole === 'manager' && authUser.role !== 'owner' && authUser.role !== 'manager') {
                continue;
            }

            const catFinalizedReport = reportsMap[cat.category_id];
            const isCategoryFinalized = !!catFinalizedReport;

            if (cat.category_id === categoryId) {
                isSingleCategoryFinalized = isCategoryFinalized;
            }

            const catGuideItems = (guideItems ?? []).filter((i: any) => i.category_id === cat.category_id);
            const catDrafts = (drafts ?? []).filter((d: any) => d.category_id === cat.category_id);

            let catTasks: any[] = [];

            if (isCategoryFinalized) {
                // Reconstruct from finalized report
                const reportItems = catFinalizedReport.payload.items || [];
                const reporterInfo = catFinalizedReport.confirmedBy ? usersMap[catFinalizedReport.confirmedBy] : null;

                catTasks = reportItems.map((repItem: any) => {
                    const originalItem = catGuideItems.find((i: any) => i.item_id === repItem.id) || null;
                    const final_qty = Number(repItem.quantity);
                    const completed = repItem.completed;
                    
                    return {
                        order_task_id: `finalized_${repItem.id}`,
                        business_id: authUser.business_id,
                        order_date: targetDate,
                        category_id: cat.category_id,
                        item_id: repItem.id,
                        supplier_id: originalItem?.supplier_id || null,
                        suggested_qty: null,
                        current_stock_qty: null,
                        final_qty: final_qty || null,
                        stock_status: 'enough',
                        order_status: completed ? 'ordered' : 'not_required',
                        ordered_by: catFinalizedReport.confirmedBy,
                        ordered_at: catFinalizedReport.confirmedAt,
                        comment_reason: null,
                        order_reference: catFinalizedReport.payload.orderReference || null,
                        shift_id: null,
                        item: originalItem || { item_id: repItem.id, product_name: repItem.name, unit: 'each' },
                        category: cat,
                        ordered_by_user: reporterInfo ? {
                            user_id: catFinalizedReport.confirmedBy,
                            first_name: reporterInfo.first_name,
                            last_name: reporterInfo.last_name,
                            role: reporterInfo.role
                        } : null
                    };
                });
            } else {
                // Return dynamic list from items + drafts
                catTasks = catGuideItems.map((item: any) => {
                    const savedDraft = catDrafts.find((d: any) => 
                        d.item_id === item.item_id && 
                        (shiftIdParam ? d.shift_id === shiftIdParam : d.shift_id === null)
                    );

                    return {
                        order_task_id: savedDraft?.order_task_id || item.item_id, // virtual ID is item_id
                        business_id: authUser.business_id,
                        order_date: targetDate,
                        category_id: cat.category_id,
                        item_id: item.item_id,
                        supplier_id: savedDraft?.supplier_id || null,
                        suggested_qty: savedDraft?.suggested_qty !== undefined ? savedDraft.suggested_qty : null,
                        current_stock_qty: savedDraft?.current_stock_qty !== undefined ? savedDraft.current_stock_qty : null,
                        final_qty: savedDraft?.final_qty !== undefined ? savedDraft.final_qty : null,
                        stock_status: savedDraft?.stock_status || 'not_checked',
                        order_status: savedDraft?.order_status || 'pending',
                        ordered_by: savedDraft?.ordered_by || null,
                        ordered_at: savedDraft?.ordered_at || null,
                        comment_reason: savedDraft?.comment_reason || null,
                        order_reference: savedDraft?.order_reference || null,
                        shift_id: null,
                        item: item,
                        category: cat,
                        ordered_by_user: savedDraft?.ordered_by ? (usersMap[savedDraft.ordered_by] ? {
                            user_id: savedDraft.ordered_by,
                            first_name: usersMap[savedDraft.ordered_by].first_name,
                            last_name: usersMap[savedDraft.ordered_by].last_name,
                            role: usersMap[savedDraft.ordered_by].role
                        } : null) : null
                    };
                });
            }

            // Resolve supplier details
            const resolvedCatTasks = catTasks.map((t: any) => {
                const itemSupplier = t.item?.supplier;
                const categorySupplier = t.category?.supplier;
                const supplier = itemSupplier || categorySupplier || null;
                return {
                    ...t,
                    supplier
                };
            });

            // Filter by order_status query if active
            let finalCatTasks = resolvedCatTasks;
            if (status && status !== 'all') {
                finalCatTasks = resolvedCatTasks.filter((t: any) => t.order_status === status);
            }

            allTasks.push(...finalCatTasks);

            // Compute statistics
            const stats = { pending: 0, ordered: 0, not_required: 0, issue: 0 };
            resolvedCatTasks.forEach((t: any) => {
                const s = t.order_status as string;
                if (s in stats) (stats as any)[s]++;
            });

            // Resolve draft author info
            let draft_saved_by_name = null;
            let draft_saved_by_role = null;
            let draft_saved_at = null;

            const shiftSpecificDrafts = catDrafts.filter((d: any) => 
                shiftIdParam ? d.shift_id === shiftIdParam : d.shift_id === null
            );

            if (!isCategoryFinalized && shiftSpecificDrafts.length > 0) {
                const sortedDrafts = [...shiftSpecificDrafts].sort((a, b) => {
                    const dateA = a.ordered_at ? new Date(a.ordered_at).getTime() : 0;
                    const dateB = b.ordered_at ? new Date(b.ordered_at).getTime() : 0;
                    return dateB - dateA;
                });
                const latestDraft = sortedDrafts[0];
                if (latestDraft && latestDraft.ordered_by_user) {
                    draft_saved_by_name = `${latestDraft.ordered_by_user.first_name} ${latestDraft.ordered_by_user.last_name}`;
                    draft_saved_by_role = latestDraft.ordered_by_user.role;
                    draft_saved_at = latestDraft.ordered_at;
                }
            }

            const catMeta = assignedCategoriesMap.get(cat.category_id);
            const proofImageRequired = catMeta ? catMeta.proof_image_required : false;
            const proofImageUrl = catMeta ? catMeta.proof_image_url : null;

            groupedResults.push({
                category_id: cat.category_id,
                category_name: cat.category_name,
                cutoff_time: cat.cutoff_time || null,
                sort_order: cat.sort_order ?? 0,
                responsible_role: cat.responsible_role ?? 'employee',
                tasks: finalCatTasks,
                stats,
                is_finalized: isCategoryFinalized,
                finalized_by: isCategoryFinalized && catFinalizedReport.confirmedBy ? usersMap[catFinalizedReport.confirmedBy] : null,
                finalized_at: isCategoryFinalized ? catFinalizedReport.confirmedAt : null,
                draft_saved_by_name,
                draft_saved_by_role,
                draft_saved_at,
                proof_image_required: proofImageRequired,
                proof_image_url: proofImageUrl
            });
        }

        const responseData = {
            date: targetDate,
            tasks: allTasks,
            grouped: groupedResults.sort((a, b) => a.sort_order - b.sort_order),
            is_finalized: isSingleCategoryFinalized,
            manual: !!manualCategoryId,
            shifts: shiftsWithOrders,
            default_shift_id: null,
            proof_image_required: categoryId ? (assignedCategoriesMap.get(categoryId)?.proof_image_required ?? false) : false,
            proof_image_url: categoryId ? (assignedCategoriesMap.get(categoryId)?.proof_image_url ?? null) : null
        };

        return successResponse(responseData);
    } catch (err) {
        console.error('[daily-orders GET]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/daily-orders
 * No-op endpoint. Retained for backwards compatibility with trigger functions.
 * Access: Owner, Manager, Employee
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('orders', 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        return successResponse({ created: 0, skipped: 0 }, 'Dynamic checklist mode is active. No database pre-generation required.');
    } catch (err) {
        console.error('[daily-orders POST]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * DELETE /api/daily-orders
 * Delete all generated DailyOrderTask rows for a given date.
 * Access: Owner, Manager
 */
export async function DELETE(request: NextRequest) {
    try {
        const authUser = await requirePermission('orders', 'delete', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const date = searchParams.get('date') ?? format(new Date(), 'yyyy-MM-dd');

        const supabase = await createClient();

        const categoryIdsParam = searchParams.get('category_ids');
        const categoryIds = categoryIdsParam ? categoryIdsParam.split(',') : null;

        // Delete associated ShiftChecklistItem tasks of category "ordering" on the target date/shifts
        let categoryQuery = supabase
            .from('OrderCategory')
            .select('category_id, category_name')
            .eq('business_id', authUser.business_id);

        if (categoryIds && categoryIds.length > 0) {
            categoryQuery = categoryQuery.in('category_id', categoryIds);
        }

        const { data: categories } = await categoryQuery;

        if (categories && categories.length > 0) {
            // Pending, untouched tasks on shifts that have not started only
            // (by the business clock): a ticked, photographed or form-backed
            // order task is history and stays. Matched on order_category_id
            // first, legacy "Order <name>" text second. With date=all, every
            // upcoming shift of the business.
            const { removePendingOrderTasksOnDay } = await import('@/lib/checklist-engine');
            try {
                await removePendingOrderTasksOnDay(
                    categories as { category_id: string; category_name: string }[],
                    date && date !== 'all' ? date : null,
                    authUser.business_id,
                    supabase
                );
            } catch (removeErr) {
                console.error('[daily-orders DELETE] Failed to remove pending order tasks:', removeErr);
            }
        }

        // Draft rows only. A row whose order_status moved past 'pending'
        // (ordered / not_required / issue, set by finalize or by hand) records
        // an order that was placed and is kept as history. NULL is an
        // untouched legacy draft.
        let query = supabase
            .from('DailyOrderTask')
            .delete()
            .eq('business_id', authUser.business_id)
            .or('order_status.eq.pending,order_status.is.null');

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
 * Reset/clear checklist items inputs for a category and date (deletes draft rows).
 * Access: Owner, Manager, Employee
 */
export async function PUT(request: NextRequest) {
    try {
        const authUser = await requirePermission('orders', 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json().catch(() => ({}));
        const date = body.date;
        const categoryId = body.category_id;

        if (!date || !categoryId) {
            return errorResponse('Missing required fields: date, category_id', 400);
        }

        const supabase = await createClient();
        
        let deleteQuery = supabase
            .from('DailyOrderTask')
            .delete()
            .eq('business_id', authUser.business_id)
            .eq('category_id', categoryId);

        if (date !== 'all') {
            deleteQuery = deleteQuery.eq('order_date', date);
        }

        const { error } = await deleteQuery;
        if (error) return errorResponse(error.message, 400);

        // Auto-complete the corresponding shift checklist item
        const { data: shifts } = await supabase
            .from('Shift')
            .select('shift_id')
            .eq('business_id', authUser.business_id)
            .or(`shift_date.eq.${date},shift_date.eq.${date}T00:00:00`);

        if (shifts && shifts.length > 0) {
            const { autoUpdateChecklistStatus } = await import('@/lib/checklist-engine');
            for (const s of shifts) {
                const sync = await autoUpdateChecklistStatus(s.shift_id, categoryId, createAdminClient());
                if (!sync.ok) {
                    console.error(`[daily-orders PUT] Checklist sync failed for shift ${s.shift_id}:`, sync.error);
                }
            }
        }

        return successResponse(null, 'Category order tasks reset successfully');
    } catch (err) {
        console.error('[daily-orders PUT]', err);
        return errorResponse('Internal server error', 500);
    }
}
