import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';

/**
 * GET /api/rosters
 * 
 * List all rosters for the business
 * Access: Owner, Manager
 * 
 * Query params:
 *   ?status=draft|published (optional)
 *   ?from=YYYY-MM-DD (optional)
 *   ?to=YYYY-MM-DD (optional)
 */
export async function GET(request: NextRequest) {
    try {
        // Supervisors may VIEW rosters (read-only); mutations remain owner/manager.
        const authUser = await requirePermission('roster', 'read', 'owner', 'manager', 'supervisor');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const status = searchParams.get('status');
        const from = searchParams.get('from');
        const to = searchParams.get('to');

        const supabase = await createClient();

        let query = supabase
            .from('Roster')
            .select('*')
            .eq('business_id', authUser.business_id)
            .order('start_date', { ascending: false });

        if (status === 'draft' || status === 'published' || status === 'locked') {
            query = query.eq('status', status);
        }
        if (from) query = query.gte('start_date', from);
        if (to) query = query.lte('end_date', to);

        const { data: rosters, error } = await query;

        if (error) return errorResponse(error.message, 400);

        return successResponse(rosters, `Found ${rosters.length} roster(s)`);
    } catch (err) {
        console.error('List rosters error:', err);
        return errorResponse('Internal server error', 500);
    }
}

/**
 * POST /api/rosters
 * 
 * Create a new roster (week block)
 * Access: Owner, Manager
 * 
 * Body:
 * {
 *   "start_date": "2026-03-03",
 *   "end_date": "2026-03-09"
 * }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['start_date', 'end_date']);
        if (validationError) return errorResponse(validationError, 400);

        const { start_date, end_date } = body;

        // Validate date order (plain YYYY-MM-DD strings compare correctly)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(start_date) || !/^\d{4}-\d{2}-\d{2}$/.test(end_date)) {
            return errorResponse('Dates must be in YYYY-MM-DD format.', 400);
        }
        if (start_date > end_date) {
            return errorResponse('start_date must be before end_date', 400);
        }

        const supabase = await createClient();

        // Prevent duplicate overlapping roster for same business. maybeSingle
        // on limit(1): `.single()` errored when TWO rosters overlapped, which
        // read as "none" and let a third one in.
        const { data: existing, error: existingError } = await supabase
            .from('Roster')
            .select('roster_id')
            .eq('business_id', authUser.business_id)
            .lte('start_date', end_date)
            .gte('end_date', start_date)
            .limit(1)
            .maybeSingle();

        if (existingError) return errorResponse('Failed to check existing rosters', 500);
        if (existing) {
            return errorResponse('A roster already exists that overlaps with this date range', 409);
        }

        const { data: roster, error } = await supabase
            .from('Roster')
            .insert({
                business_id: authUser.business_id,
                start_date,
                end_date,
                // A new roster holds no shifts, so it is a draft: its status
                // follows its shifts from here on (ROSTER_AUDIT.md 4.2).
                status: 'draft',
                created_by: authUser.user_id,
                published_at: null
            })
            .select()
            .single();

        if (error) return errorResponse(error.message, 400);

        return successResponse(roster, 'Roster created successfully', 201);
    } catch (err) {
        console.error('Create roster error:', err);
        return errorResponse('Internal server error', 500);
    }
}
