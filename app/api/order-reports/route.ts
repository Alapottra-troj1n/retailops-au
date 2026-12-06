import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { createNotification } from '@/lib/notifications';
import { requiresOrderShift } from '@/lib/order-guide-engine';
import { callerEmployeeId } from '@/lib/roster-guards';

/**
 * GET /api/order-reports
 * Retrieves permanent historical order reports for the business.
 * Access: Owner, Manager (read-only, own business)
 *
 * Query params (optional):
 *   ?shift_id=uuid     — only the orders placed from one shift, so the roster
 *                         can show "View submitted order" on that shift's tasks
 *   ?category_id=uuid  — only one order category
 */
export async function GET(request: NextRequest) {
    try {
        // Managers read too: the roster's shift dialog shows them the order
        // that was placed from a task, exactly as it shows a compliance log.
        const authUser = await requirePermission('order_guide', 'read', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const supabase = createAdminClient();
        const { searchParams } = new URL(request.url);
        const shiftFilter = searchParams.get('shift_id');
        const categoryFilter = searchParams.get('category_id');

        // Reads the OrderReport table (migration 001), not AuditLog. The write
        // moved there in d7a49ef, leaving the audit write best-effort; a history
        // page built on a write that is allowed to fail silently loses records.
        // The 24 pre-existing reports were backfilled by that migration, so the
        // history this returns is continuous across the change.
        //
        // Category name comes from OrderCategory so a rename is reflected here,
        // with the name captured in the payload as the fallback for a category
        // that has since been deleted.
        let query = supabase
            .from('OrderReport')
            .select(`
                report_id,
                category_id,
                order_date,
                shift_id,
                confirmed_by,
                confirmed_at,
                order_reference,
                total_quantity,
                proof_image_url,
                payload,
                category:OrderCategory(category_name)
            `)
            .eq('business_id', authUser.business_id)
            .order('confirmed_at', { ascending: false });
        if (shiftFilter) query = query.eq('shift_id', shiftFilter);
        if (categoryFilter) query = query.eq('category_id', categoryFilter);

        const { data, error } = await query;
        if (error) return errorResponse(error.message, 400);

        const userIds = [...new Set((data ?? []).map((r: any) => r.confirmed_by).filter(Boolean))];
        const usersMap: Record<string, { first_name: string; last_name: string; role: string }> = {};
        if (userIds.length > 0) {
            const { data: users } = await supabase
                .from('User')
                .select('user_id, first_name, last_name, role')
                .in('user_id', userIds);

            if (users) {
                users.forEach((u: any) => {
                    usersMap[u.user_id] = {
                        first_name: u.first_name,
                        last_name: u.last_name,
                        role: u.role
                    };
                });
            }

            // confirmed_by is an auth uid, and a plain employee has no "User"
            // row (lib/auth.ts:174-186) — only owners and managers are carried
            // there. Without this fallback every employee-confirmed order reads
            // back as "System", which is how the history page would have
            // reported them once migration 016 let them be written at all.
            // Same two-step lookup as daily-orders/route.ts:352-368.
            const missingUserIds = userIds.filter((id: string) => !usersMap[id]);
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

        // Units for each ordered product. Reports written before 2026-09-16
        // carry no unit in their payload — "10" with nothing to say whether
        // that is 10 tomatoes or 10 boxes — so the guide item is consulted by
        // id. A payload unit, once present, wins: it is what was true when the
        // order was placed, even if the guide item has since changed.
        const itemIds = [...new Set((data ?? []).flatMap((r: any) => (r.payload?.items ?? []).map((i: any) => i.id).filter(Boolean)))];
        const unitById: Record<string, string> = {};
        if (itemIds.length > 0) {
            const { data: guideItems } = await supabase
                .from('OrderGuideItem')
                .select('item_id, unit')
                .in('item_id', itemIds);
            for (const gi of guideItems ?? []) if (gi.unit) unitById[gi.item_id] = gi.unit;
        }

        const reports = (data ?? []).map((report: any) => {
            const payload = report.payload || {};
            const userInfo = report.confirmed_by ? usersMap[report.confirmed_by] : null;
            return {
                id: report.report_id,
                date: report.order_date,
                shiftId: report.shift_id ?? null,
                categoryId: report.category_id ?? null,
                proofImageUrl: report.proof_image_url ?? payload.proofImageUrl ?? null,
                categoryName: report.category?.category_name || payload.categoryName || 'Unknown Category',
                totalQuantity: report.total_quantity ?? payload.totalQuantity ?? 0,
                orderReference: report.order_reference ?? payload.orderReference ?? null,
                progress: payload.progress || 0,
                manual: payload.manual === true,
                items: (payload.items || []).map((i: any) => ({ ...i, unit: i.unit ?? unitById[i.id] ?? null })),
                confirmedAt: report.confirmed_at,
                confirmedBy: report.confirmed_by,
                confirmedByUserName: userInfo ? `${userInfo.first_name} ${userInfo.last_name}` : 'System',
                confirmedByUserRole: userInfo ? userInfo.role : ''
            };
        });

        return successResponse(reports);
    } catch (err: any) {
        console.error('[order-reports GET]', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * Finds the shift an employee's or manager's order belongs to, for the case
 * where the confirmation screen was reached without a shift in the URL.
 *
 * An order that is not bound to a shift clears no shift's checklist task, so
 * every other employee rostered that day still sees the category as pending and
 * is held at clock-out for work that was already done. Binding the report to the
 * right shift is what makes the confirmation visible to them.
 *
 * Uses the same resolution the attendance routes use (attendance/me:160-167) so
 * the shift chosen here is the shift the clock-out gate will look for.
 *
 * Returns null when there genuinely is no published shift — the caller refuses.
 */
async function resolveShiftForOrder(
    supabase: ReturnType<typeof createAdminClient>,
    authUser: { business_id: string },
    employeeId: string | undefined,
    date: string
): Promise<string | null> {
    if (!employeeId) return null;

    const { data: shifts, error } = await supabase
        .from('Shift')
        .select('shift_id, start_time, end_time')
        .eq('business_id', authUser.business_id)
        .eq('employee_id', employeeId)
        .eq('shift_status', 'published')
        .or(`shift_date.eq.${date},shift_date.eq.${date}T00:00:00`);

    if (error) {
        console.error('[order-reports POST] Shift lookup failed:', error.message);
        return null;
    }
    if (!shifts || shifts.length === 0) return null;

    const { getBusinessTimezone } = await import('@/lib/auth');
    const { resolveActiveOrClosestShift } = await import('@/lib/shift-utils');
    const timezone = (await getBusinessTimezone(authUser.business_id)) || 'Australia/Sydney';

    return resolveActiveOrClosestShift(shifts, timezone)?.shift_id ?? null;
}

/**
 * POST /api/order-reports
 * Saves a category order report and resets the checklist tasks for that category.
 * Access: Owner, Manager, Employee
 *
 * Gated on `orders`, not on `order_guide`.
 *
 * This route shares a URL with the reports history above, but the two are
 * different jobs: GET reads the guide's report archive (an owner's screen),
 * while POST is the act of placing the daily order — the one thing the `orders`
 * module exists for, whose own registry entry reads "The daily stock order.
 * Full access can place it."
 *
 * Gating it on `order_guide` meant a custom role granted `orders: write` could
 * open the ordering screen, count the stock and fill in every quantity, and
 * then be refused at the Confirm button — the module could do everything except
 * the thing it is named after. Built-in roles never saw it, because they pass on
 * the fallback list rather than on the matrix.
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('orders', 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json().catch(() => ({}));
        const { date, categoryId, categoryName, totalQuantity, progress, items, shiftId, proofImageUrl, orderReference } = body;
        // A manual order (lib/orders/manual-order.ts): a category that is not a
        // task on the caller's shift. Checked below, after the shift resolves.
        const manual = body.manual === true;

        if (!date || !categoryId || !categoryName) {
            return errorResponse('Missing required fields (date, categoryId, categoryName)', 400);
        }

        const activeItems = (items || []).filter((item: any) => item.completed);
        if (activeItems.length === 0) {
            return errorResponse('Cannot confirm an order with no selected items.', 400);
        }

        const hasInvalidItem = activeItems.some((item: any) => {
            const q = Number(item.quantity);
            return isNaN(q) || q <= 0;
        });

        if (hasInvalidItem) {
            return errorResponse('Order contains items with invalid or zero quantities.', 400);
        }

        const supabase = createAdminClient();

        // Shift linkage.
        //
        // THE RULE: every order placed by an employee or manager belongs to a
        // shift. Only an owner may confirm an order without one — they do not
        // clock in or out, and the categories they are responsible for never
        // reach an employee's checklist (checklist-engine.ts:216-225 filters
        // them at creation), so an owner's shift-less order strands nobody.
        //
        // The shift normally arrives in the URL
        // (app/employee/orders/[categoryId]/page.tsx:38). It is missing whenever
        // the screen was reached any other way — the order-cutoff push
        // notification (order-guide-engine.ts:380), the "Open Checklist" tile
        // (manager/order-guide/page.tsx:190), a bookmark, a shared link.
        //
        // Missing from the URL does NOT mean the person has no shift, so this
        // resolves it rather than refusing. Refusal is reserved for the case
        // where they genuinely have none, which is what the rule is about.
        //
        // Every id in the body is checked against the caller's business
        // before use: this runs on the admin client, which RLS does not
        // restrict, so an unchecked shiftId / categoryId from another business
        // would have its checklist ticked and a report pointed at it.
        const { data: category, error: categoryError } = await supabase
            .from('OrderCategory')
            .select('category_id, category_name, responsible_role')
            .eq('business_id', authUser.business_id)
            .eq('category_id', categoryId)
            .maybeSingle();
        if (categoryError) {
            console.error('[order-reports POST] Category lookup failed:', categoryError.message);
            return errorResponse('Could not verify the order category.', 500);
        }
        if (!category) return errorResponse('Order category not found', 404);

        // Same rule the ordering screens apply (requiresOrderShift): custom
        // roles and supervisors included, so they are never shown an order
        // they cannot then confirm.
        const shiftBound = requiresOrderShift(authUser.role);
        const ownEmployeeId = shiftBound ? await callerEmployeeId(authUser, supabase) : undefined;

        let resolvedShiftId: string | null = null;
        if (shiftId) {
            const { data: shift, error: shiftError } = await supabase
                .from('Shift')
                .select('shift_id, employee_id')
                .eq('business_id', authUser.business_id)
                .eq('shift_id', shiftId)
                .maybeSingle();
            if (shiftError) {
                console.error('[order-reports POST] Shift lookup failed:', shiftError.message);
                return errorResponse('Could not verify the shift.', 500);
            }
            if (!shift) return errorResponse('Shift not found', 404);
            // Staff confirm orders against their OWN shift. Only the owner
            // (not shift-bound) may record an order against someone else's.
            if (shiftBound && (!ownEmployeeId || shift.employee_id !== ownEmployeeId)) {
                return errorResponse('You can only confirm an order against your own shift.', 403);
            }
            resolvedShiftId = shift.shift_id;
        }

        if (shiftBound && !resolvedShiftId) {
            resolvedShiftId = await resolveShiftForOrder(supabase, authUser, ownEmployeeId, String(date).slice(0, 10));

            if (!resolvedShiftId) {
                return errorResponse(
                    'This order must be confirmed against your shift, and you have no published shift on this date. ' +
                    'Open the order from your shift checklist, or ask a manager to roster the shift first.',
                    400
                );
            }
        }

        // A manual order: today, the caller's own shift, a category they may
        // order and that is NOT a task on that shift — so confirming it can
        // never tick, or count against, any task.
        if (manual) {
            const { manualOrderProblem } = await import('@/lib/orders/manual-order');
            const { getBusinessTimezone } = await import('@/lib/auth');
            const { getDateInTimezone } = await import('@/lib/timezone-utils');
            const timezone = (await getBusinessTimezone(authUser.business_id)) || 'Australia/Sydney';
            const problem = await manualOrderProblem(supabase, {
                user: authUser,
                businessId: authUser.business_id,
                shiftId: resolvedShiftId,
                date: String(date).slice(0, 10),
                today: getDateInTimezone(new Date().toISOString(), timezone),
                category,
            });
            if (problem) return errorResponse(problem, 403);
        }

        // The PO number the person typed on the confirmation screen. It is
        // stored twice on purpose: `order_reference` is the queryable column
        // (migration 001 created it and nothing had ever written to it), and
        // `payload.orderReference` is what daily-orders/route.ts:440 already
        // reads back to repopulate the field after confirmation. Writing only
        // the column would leave that read returning null.
        const normalizedOrderReference = typeof orderReference === 'string' && orderReference.trim()
            ? orderReference.trim()
            : null;

        const payload = {
            date,
            categoryName,
            totalQuantity,
            progress,
            items, // [{ id, name, quantity, completed }]
            shiftId: resolvedShiftId,
            proofImageUrl: proofImageUrl || null,
            orderReference: normalizedOrderReference,
            // In the payload rather than a column: no migration, and the
            // report archive and the staff history read it from here.
            ...(manual ? { manual: true } : {})
        };

        // 1. Save the report. This is the record the clock-out gate reads, so the
        //    write is FATAL — it previously went only to AuditLog through logAudit,
        //    which logs its error and carries on (lib/audit.ts:45). A failed write
        //    therefore reported success to the employee while no record existed, so
        //    the checklist task never completed and they were blocked at clock-out
        //    with nothing to explain why.
        //
        //    Re-confirming the same category/date/shift updates the existing row
        //    rather than erroring on the unique index.
        //
        //    A manual order and a task order of the same category on one shift
        //    are SEPARATE records (migration 067): the conflict target includes
        //    is_manual, a column generated from payload.manual. Re-confirming the
        //    same kind still updates its own row.
        //
        //    Fallback to the old one-per-category target when:
        //      - 067 has not run (no is_manual column / no 5-column index), or
        //      - 067 step A ran but step B has not (the old 4-column index still
        //        forbids a second row: 23505). Then the old behaviour applies
        //        (the newer order replaces the other) until step B runs.
        const reportRow = {
            business_id: authUser.business_id,
            category_id: categoryId,
            order_date: String(date).slice(0, 10),
            shift_id: resolvedShiftId,
            confirmed_by: authUser.user_id,
            order_reference: normalizedOrderReference,
            total_quantity: totalQuantity ?? null,
            proof_image_url: proofImageUrl || null,
            payload,
            confirmed_at: new Date().toISOString()
        };
        let { error: reportError } = await supabase
            .from('OrderReport')
            .upsert(reportRow, { onConflict: 'business_id,category_id,order_date,shift_id,is_manual' });

        if (reportError && ['42P10', '42703', 'PGRST204', '23505'].includes(String(reportError.code))) {
            console.warn('[order-reports POST] Separate manual/task orders unavailable (migration 067 not fully run):', reportError.code);
            ({ error: reportError } = await supabase
                .from('OrderReport')
                .upsert(reportRow, { onConflict: 'business_id,category_id,order_date,shift_id' }));
        }

        if (reportError) {
            console.error('[order-reports POST] Failed to save order report:', reportError.message);
            return errorResponse(
                'Could not save the order confirmation. Nothing has been recorded — please try again.',
                500
            );
        }

        // 2. Audit trail. Best-effort by design: this is now a genuine audit record
        //    rather than the primary store, so losing one must not fail the request.
        await logAudit({
            businessId: authUser.business_id,
            tableName: 'OrderReport',
            recordId: categoryId,
            action: 'INSERT',
            changedBy: authUser.user_id,
            afterValue: payload,
            reason: categoryName
        });

        // 3. Delete temporary category daily tasks in DailyOrderTask table (Clean up drafts)
        let deleteQuery = supabase
            .from('DailyOrderTask')
            .delete()
            .eq('business_id', authUser.business_id)
            .eq('category_id', categoryId)
            .eq('order_date', date);

        // Drafts predating the shift-scoping work carry no shift_id (migration 003
        // is still deferred), so a shift-linked confirmation must clear both its
        // own rows and the unscoped ones — otherwise stale drafts survive the
        // confirmation and reappear on the next visit.
        if (resolvedShiftId) {
            deleteQuery = deleteQuery.or(`shift_id.eq.${resolvedShiftId},shift_id.is.null`);
        } else {
            deleteQuery = deleteQuery.is('shift_id', null);
        }

        const { error: deleteError } = await deleteQuery;

        if (deleteError) {
            console.error('[order-reports POST] Failed to delete tasks:', deleteError);
            return errorResponse(`Failed to clean up checklist: ${deleteError.message}`, 400);
        }

        // 3. Mark the corresponding shift checklist item as 'done'.
        //
        //    Uses the SAME shift the report was written against. It previously
        //    re-derived one here — taking shifts[0] of an unfiltered, unordered
        //    query, with no shift_status filter — while the report itself was
        //    saved with shift_id NULL. The two therefore disagreed: the task was
        //    ticked on a guessed shift that the clock-out gate then could not
        //    match to any report, which is the mismatch this whole area is about.
        //
        //    A manual order has no task to tick (checked above), so it skips
        //    this outright rather than relying on the lookups finding nothing.
        if (resolvedShiftId && !manual) {
            // Resolve by the category foreign key (migration 002); fall back to
            // the task name only for unlinked rows created before it. Every
            // read and write is scoped to the caller's business.
            const { data: linkedItem } = await supabase
                .from('ShiftChecklistItem')
                .select('checklist_item_id, status, proof_image_required, proof_image_url')
                .eq('business_id', authUser.business_id)
                .eq('shift_id', resolvedShiftId)
                .eq('order_category_id', category.category_id)
                .limit(1)
                .maybeSingle();

            let checklistItem = linkedItem;

            if (!checklistItem) {
                const legacyTexts = Array.from(new Set(
                    [category.category_name, categoryName].filter(Boolean).map((n: string) => `Order ${n}`)
                ));
                const { data: legacyItem } = await supabase
                    .from('ShiftChecklistItem')
                    .select('checklist_item_id, status, proof_image_required, proof_image_url')
                    .eq('business_id', authUser.business_id)
                    .eq('shift_id', resolvedShiftId)
                    .is('order_category_id', null)
                    .in('task_text', legacyTexts)
                    .limit(1)
                    .maybeSingle();
                checklistItem = legacyItem;
            }

            if (checklistItem) {
                if (checklistItem.proof_image_required && !proofImageUrl && !checklistItem.proof_image_url) {
                    return errorResponse('A proof image is required to finalize this category order.', 400);
                }

                await supabase
                    .from('ShiftChecklistItem')
                    .update({
                        status: 'done',
                        completed_by: authUser.user_id,
                        completed_at: new Date().toISOString(),
                        proof_image_url: proofImageUrl || checklistItem.proof_image_url || null
                    })
                    .eq('business_id', authUser.business_id)
                    .eq('shift_id', resolvedShiftId)
                    .eq('checklist_item_id', checklistItem.checklist_item_id);
            }
        }

        // 4. Send notification if completed by an employee or manager
        if (authUser.role === 'employee' || authUser.role === 'manager') {
            try {
                const { data: owners } = await supabase
                    .from('User')
                    .select('user_id')
                    .eq('business_id', authUser.business_id)
                    .eq('role', 'owner');

                const ownerUserIds = (owners ?? []).map((o: any) => o.user_id);
                if (ownerUserIds.length > 0) {
                    const actorName = `${authUser.first_name} ${authUser.last_name}`;
                    // The business's clock, not the server's (UTC on Vercel).
                    const { getBusinessTimezone } = await import('@/lib/auth');
                    const { getTimeInTimezone } = await import('@/lib/timezone-utils');
                    const timezone = (await getBusinessTimezone(authUser.business_id)) || 'Australia/Sydney';
                    const confirmTime = getTimeInTimezone(new Date().toISOString(), timezone);

                    await createNotification({
                        business_id: authUser.business_id,
                        user_ids: ownerUserIds,
                        actor_id: authUser.user_id,
                        type: 'ORDER_CONFIRMED',
                        title: manual ? 'New Manual Order Confirmed' : 'New Order Confirmed',
                        message: manual
                            ? `${actorName} placed a manual ${categoryName} order (not a task on their shift) at ${confirmTime}.`
                            : `🎉 Great job! ${actorName} has submitted the ${categoryName} order successfully at ${confirmTime}.`,
                        entity_id: categoryId,
                        entity_type: 'order_category',
                        link_url: '/owner/order-guide/reports'
                    });
                }
            } catch (notifyErr) {
                console.error('[order-reports POST] Failed to send order notification:', notifyErr);
            }
        }

        return successResponse({ saved: true, reset: true }, 'Order report successfully saved and checklist reset');
    } catch (err: any) {
        console.error('[order-reports POST]', err);
        return errorResponse('Internal server error', 500);
    }
}
