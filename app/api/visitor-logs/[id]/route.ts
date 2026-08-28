import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getBusinessTimezone, requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { getVisit, hydrateUserNames, updateVisit, voidVisit } from '@/lib/visitor-engine';
import { normaliseText, validateVisitorInput, MAX_LENGTHS } from '@/lib/visitor-utils';
import { VisitorType } from '@/types/database';

/**
 * ⚠️ Every handler below scopes its query by visit_id AND business_id. A
 * non-UUID id makes Postgres raise 22P02, the query errors, and the route 404s
 * or 500s — it never falls through to another business's data. Fail-closed by
 * construction; do not "simplify" the business_id filter away.
 */

/**
 * GET /api/visitor-logs/[id]
 *
 * Retrieve one visitor record, including the signature.
 * Access: Owner, Manager, Employee
 */
export async function GET(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('visitor_log', 'read', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const supabase = createAdminClient();

        const visit = await getVisit(id, authUser.business_id, supabase);
        if (!visit) return errorResponse('Visitor record not found', 404);

        const actors = await hydrateUserNames([visit], authUser.business_id, supabase);

        return successResponse({
            ...visit,
            recorded_by_name: visit.recorded_by ? (actors[visit.recorded_by]?.name ?? null) : null,
            recorded_by_role: visit.recorded_by ? (actors[visit.recorded_by]?.role ?? null) : null,
            voided_by_name: visit.voided_by ? (actors[visit.voided_by]?.name ?? null) : null,
            voided_by_role: visit.voided_by ? (actors[visit.voided_by]?.role ?? null) : null,
        }, 'Visitor record loaded');
    } catch (err: any) {
        console.error('[visitor-logs/[id] GET]', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}

/**
 * PATCH /api/visitor-logs/[id]
 *
 * Correct a mis-keyed visitor record.
 * Access: Owner, Manager
 *
 * The signature and the record status are NOT editable. Those are evidence,
 * not fields — a record you can rewrite proves nothing. Attempts to change
 * them are rejected explicitly rather than silently dropped, so the caller
 * learns the edit did not happen.
 */
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('visitor_log', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const body = await request.json().catch(() => ({}));
        const supabase = createAdminClient();

        const existing = await getVisit(id, authUser.business_id, supabase);
        if (!existing) return errorResponse('Visitor record not found', 404);

        if (existing.record_status === 'voided') {
            return errorResponse('This visitor record has been voided and cannot be edited.', 400);
        }

        const keys = Object.keys(body);
        if (keys.some(k => k.startsWith('visitor_signature') || k === 'visitor_signed_at')) {
            return errorResponse('A signature cannot be changed after the visit is recorded.', 400);
        }
        if (keys.includes('record_status')) {
            return errorResponse('Use DELETE to void a visitor record.', 400);
        }

        const inputError = validateVisitorInput(body, { requireIdentity: false });
        if (inputError) return errorResponse(inputError, 400);

        const timezone = await getBusinessTimezone(authUser.business_id);

        const updated = await updateVisit(id, authUser.business_id, {
            ...(body.visitor_name !== undefined && { visitor_name: String(body.visitor_name) }),
            ...(body.visitor_company !== undefined && {
                visitor_company: normaliseText(body.visitor_company, MAX_LENGTHS.visitor_company),
            }),
            ...(body.visitor_phone !== undefined && {
                visitor_phone: normaliseText(body.visitor_phone, MAX_LENGTHS.visitor_phone),
            }),
            ...(body.visitor_type !== undefined && { visitor_type: body.visitor_type as VisitorType }),
            ...(body.visit_purpose !== undefined && {
                visit_purpose: normaliseText(body.visit_purpose, MAX_LENGTHS.visit_purpose),
            }),
            ...(body.notes !== undefined && { notes: normaliseText(body.notes, MAX_LENGTHS.notes) }),
            ...(body.arrived_at !== undefined && { arrived_at: body.arrived_at }),
        }, timezone, supabase);

        if (!updated) return errorResponse('Visitor record not found', 404);

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'VisitorLog',
            recordId: id,
            action: 'UPDATE',
            changedBy: authUser.user_id,
            beforeValue: existing,
            afterValue: updated,
            reason: 'Visitor record corrected',
        });

        return successResponse(updated, 'Visitor record updated');
    } catch (err: any) {
        console.error('[visitor-logs/[id] PATCH]', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}

/**
 * DELETE /api/visitor-logs/[id]?reason=...
 *
 * Void a visitor record. Access: Owner
 *
 * This is a SOFT void — the row is marked, never removed. A WHS register that
 * can be silently erased is not a register. A manager can create a record but
 * not retract one; that separation is the whole reason voiding is owner-only.
 *
 * The reason arrives as a query param because apiDelete sends no request body.
 */
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const authUser = await requirePermission('visitor_log', 'delete', 'owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { id } = await params;
        const { searchParams } = new URL(request.url);
        const reason = (searchParams.get('reason') || '').trim();

        if (!reason) {
            return errorResponse('A reason is required to void a visitor record.', 400);
        }
        if (reason.length > MAX_LENGTHS.notes) {
            return errorResponse(`Reason must be ${MAX_LENGTHS.notes} characters or fewer.`, 400);
        }

        const supabase = createAdminClient();
        const voided = await voidVisit(id, authUser.business_id, authUser.user_id, reason, supabase);

        if (!voided) return errorResponse('Visitor record not found', 404);

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'VisitorLog',
            recordId: id,
            action: 'DELETE',
            changedBy: authUser.user_id,
            afterValue: voided,
            reason: `Visitor record voided: ${reason}`,
        });

        return successResponse(voided, 'Visitor record voided');
    } catch (err: any) {
        console.error('[visitor-logs/[id] DELETE]', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}
