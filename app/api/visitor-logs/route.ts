import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getBusinessTimezone, requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import {
    getVisitCounts,
    hydrateUserNames,
    listVisits,
    recordVisit,
} from '@/lib/visitor-engine';
import {
    isValidDateString,
    normaliseText,
    validateVisitorInput,
    validateAttachmentPaths,
    MAX_LENGTHS,
    VISITOR_TYPES,
} from '@/lib/visitor-utils';
import { VisitorType } from '@/types/database';

/**
 * GET /api/visitor-logs
 *
 * List the venue visitor register.
 * Access: Owner, Manager, Employee
 *
 * Employees sign visitors in at the door, so they can read the register and
 * add to it. Correcting and voiding records stays with Owner/Manager.
 *
 * Query params:
 *   paginate, page, limit, search, date_from, date_to, visitor_type, company,
 *   record_status (active|voided|all), sortBy, sortDir
 *
 * Dates are BUSINESS-LOCAL YYYY-MM-DD and are compared against visit_date, a
 * plain date column — no timezone conversion happens on this path.
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requirePermission('visitor_log', 'read', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const dateFrom = searchParams.get('date_from');
        const dateTo = searchParams.get('date_to');
        const visitorType = searchParams.get('visitor_type');
        const recordStatus = searchParams.get('record_status');

        if (dateFrom && !isValidDateString(dateFrom)) {
            return errorResponse('Invalid date filter. Use YYYY-MM-DD.', 400);
        }
        if (dateTo && !isValidDateString(dateTo)) {
            return errorResponse('Invalid date filter. Use YYYY-MM-DD.', 400);
        }
        if (dateFrom && dateTo && dateFrom > dateTo) {
            return errorResponse('date_from cannot be after date_to.', 400);
        }
        if (visitorType && !VISITOR_TYPES.includes(visitorType as VisitorType)) {
            return errorResponse('Invalid visitor type.', 400);
        }
        if (recordStatus && !['active', 'voided', 'all'].includes(recordStatus)) {
            return errorResponse('Invalid record status filter.', 400);
        }

        // Only an owner may look at voided records — they are the only role
        // that can void one, so nobody else has a reason to review them.
        if (recordStatus && recordStatus !== 'active' && authUser.role !== 'owner') {
            return errorResponse('Only an owner can view voided visitor records.', 403);
        }

        const supabase = createAdminClient();
        const page = Number(searchParams.get('page')) || 1;
        const limit = Number(searchParams.get('limit')) || 20;

        const { visits, total } = await listVisits({
            business_id: authUser.business_id,
            page,
            limit,
            search: searchParams.get('search'),
            date_from: dateFrom,
            date_to: dateTo,
            visitor_type: visitorType as VisitorType | null,
            company: searchParams.get('company'),
            record_status: (recordStatus as 'active' | 'voided' | 'all') || 'active',
            sortBy: searchParams.get('sortBy'),
            sortDir: searchParams.get('sortDir') === 'asc' ? 'asc' : 'desc',
        }, supabase);

        const actors = await hydrateUserNames(visits, authUser.business_id, supabase);
        const shaped = visits.map(v => ({
            ...v,
            recorded_by_name: v.recorded_by ? (actors[v.recorded_by]?.name ?? null) : null,
            recorded_by_role: v.recorded_by ? (actors[v.recorded_by]?.role ?? null) : null,
            voided_by_name: v.voided_by ? (actors[v.voided_by]?.name ?? null) : null,
            voided_by_role: v.voided_by ? (actors[v.voided_by]?.role ?? null) : null,
        }));

        if (searchParams.get('paginate') !== 'true') {
            return successResponse(shaped, `Found ${shaped.length} visitor record(s)`);
        }

        const counts = await getVisitCounts(authUser.business_id, dateFrom, dateTo, supabase);

        return successResponse({
            visits: shaped,
            meta: { total_count: total, page, limit, counts },
        }, `Found ${shaped.length} visitor record(s)`);
    } catch (err: any) {
        console.error('[visitor-logs GET]', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}

/**
 * POST /api/visitor-logs
 *
 * Record a visitor entering the venue.
 * Access: Owner, Manager, Employee
 *
 * The signature is optional: staff still record a visitor who could not or
 * would not sign. An unsigned row is an honest record.
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('visitor_log', 'write', 'owner', 'manager', 'employee');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json().catch(() => ({}));

        const validationError = validateRequiredFields(body, ['visitor_name', 'visitor_type']);
        if (validationError) return errorResponse(validationError, 400);

        const inputError = validateVisitorInput(body);
        if (inputError) return errorResponse(inputError, 400);

        // Photos attached in the form (migration 068): only this business's uploads.
        const attachments = validateAttachmentPaths(body.attachment_paths, authUser.business_id);
        if ('error' in attachments) return errorResponse(attachments.error, 400);

        const supabase = createAdminClient();
        const timezone = await getBusinessTimezone(authUser.business_id);

        const visit = await recordVisit({
            // Tenant and author come from the session, never from the body.
            business_id: authUser.business_id,
            recorded_by: authUser.user_id,

            visitor_name: String(body.visitor_name),
            visitor_company: normaliseText(body.visitor_company, MAX_LENGTHS.visitor_company),
            visitor_phone: normaliseText(body.visitor_phone, MAX_LENGTHS.visitor_phone),
            visitor_type: body.visitor_type as VisitorType,
            visit_purpose: normaliseText(body.visit_purpose, MAX_LENGTHS.visit_purpose),
            arrived_at: body.arrived_at || null,
            visitor_signature_url: body.visitor_signature_url || null,
            visitor_signature_path: body.visitor_signature_path || null,
            notes: normaliseText(body.notes, MAX_LENGTHS.notes),
            attachment_paths: attachments.paths,
        }, timezone, supabase);

        // Best-effort by design: the register itself is already saved above, and
        // losing the audit trail entry must not fail the request.
        await logAudit({
            businessId: authUser.business_id,
            tableName: 'VisitorLog',
            recordId: visit.visit_id,
            action: 'INSERT',
            changedBy: authUser.user_id,
            afterValue: visit,
            reason: `Visitor recorded: ${visit.visitor_name}`,
        });

        return successResponse(visit, 'Visitor recorded successfully', 201);
    } catch (err: any) {
        console.error('[visitor-logs POST]', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}
