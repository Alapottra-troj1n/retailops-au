import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAuthUser, getBusinessTimezone } from '@/lib/auth';
import { businessToday } from '@/lib/business-time';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import {
    assignmentStatus,
    awaitingSignoff,
    checklistLines,
    isForRole,
    loadPerson,
    toEmbedUrl,
    type TrainingAssignment,
    type TrainingItem,
} from '@/lib/training-engine';

/**
 * The item and the caller's assignment for it, if the caller may see it:
 * assigned to them, or meant for their role — and active either way (AC2, AC9).
 */
async function loadForCaller(itemId: string) {
    const authUser = await getAuthUser();
    if (!authUser?.employee_id) return { error: errorResponse('A staff profile is required to view training.', 401) };

    const db = createAdminClient();
    const bid = authUser.business_id;
    const employeeId = authUser.employee_id;

    const [{ data: item }, { data: assignment }] = await Promise.all([
        db.from('TrainingItem').select('*').eq('item_id', itemId).eq('business_id', bid).eq('is_active', true).maybeSingle(),
        db.from('TrainingAssignment').select('*').eq('item_id', itemId).eq('employee_id', employeeId).eq('business_id', bid).maybeSingle(),
    ]);
    if (!item) return { error: errorResponse('Training not found.', 404) };

    if (!assignment) {
        const person = await loadPerson(db, bid, employeeId);
        if (!person || !isForRole(item as TrainingItem, person)) return { error: errorResponse('Training not found.', 404) };
    }

    return { authUser, db, employeeId, item: item as TrainingItem, assignment: assignment as TrainingAssignment | null };
}

/**
 * GET /api/training/me/[itemId]
 *
 * The training detail page (PDF §8, AC3): the item, an `embed_url` for an
 * iframe where YouTube / Google Drive allow it (null otherwise — open `url`
 * in a new tab), checklist lines, and where the caller stands.
 *
 * Access: anyone signed in with a staff profile, for items they may see.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ itemId: string }> }) {
    try {
        const loaded = await loadForCaller((await params).itemId);
        if ('error' in loaded) return loaded.error;
        const { authUser, db, item, assignment } = loaded;

        let category: string | null = null;
        if (item.category_id) {
            const { data } = await db.from('TrainingCategory').select('name').eq('category_id', item.category_id).eq('business_id', authUser.business_id).maybeSingle();
            category = data?.name ?? null;
        }
        const today = businessToday(await getBusinessTimezone(authUser.business_id));

        return successResponse({
            item_id: item.item_id,
            title: item.title,
            description: item.description,
            category,
            content_type: item.content_type,
            source: item.source,
            url: item.url,
            embed_url: toEmbedUrl(item.url),
            steps: item.steps,
            checklist: item.content_type === 'checklist' ? checklistLines(item.steps) : [],
            estimated_minutes: item.estimated_minutes,
            version: item.version,
            updated_at: item.updated_at,
            assignment: assignment
                ? {
                    assignment_id: assignment.assignment_id,
                    assigned_date: assignment.assigned_date,
                    due_date: assignment.due_date,
                    completed_at: assignment.completed_at,
                    status: assignmentStatus(assignment, today),
                    awaiting_signoff: awaitingSignoff(assignment, item),
                    signed_off_at: assignment.signed_off_at,
                }
                : null,
        });
    } catch (err) {
        console.error('[training/me/item GET]', err);
        return errorResponse('Could not load this training.', 500);
    }
}

/**
 * POST /api/training/me/[itemId]
 *
 * "I have watched/read and understood this" (PDF §7.3, AC4). Marks the
 * caller's assignment Completed and stores the completed date automatically
 * (AC5). A role item nobody assigned is recorded as a self-started assignment
 * (assigned_by null) so it shows on the dashboard.
 *
 * Body for a checklist: { checked: number } — how many lines were ticked;
 * every line must be ticked.
 *
 * Access: anyone signed in with a staff profile, for items they may see.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ itemId: string }> }) {
    try {
        const loaded = await loadForCaller((await params).itemId);
        if ('error' in loaded) return loaded.error;
        const { authUser, db, employeeId, item, assignment } = loaded;

        if (assignment?.status === 'completed') return errorResponse('You have already completed this training.', 409);

        if (item.content_type === 'checklist') {
            const body = await request.json().catch(() => ({}));
            const lines = checklistLines(item.steps).length;
            if (Number(body.checked) < lines) return errorResponse('Tick every item on the checklist first.', 400);
        }

        const now = new Date().toISOString();
        const today = businessToday(await getBusinessTimezone(authUser.business_id));

        const { data, error } = assignment
            ? await db
                .from('TrainingAssignment')
                .update({ status: 'completed', completed_at: now })
                .eq('assignment_id', assignment.assignment_id)
                .eq('business_id', authUser.business_id)
                .eq('status', 'not_started')   // a double tap completes once
                .select('*')
                .maybeSingle()
            : await db
                .from('TrainingAssignment')
                .insert({
                    business_id: authUser.business_id,
                    item_id: item.item_id,
                    employee_id: employeeId,
                    assigned_date: today,
                    assigned_by: null,
                    status: 'completed',
                    completed_at: now,
                })
                .select('*')
                .maybeSingle();
        if (error) {
            if (error.code === '23505') return errorResponse('You have already completed this training.', 409);
            return errorResponse(error.message, 400);
        }
        if (!data) return errorResponse('You have already completed this training.', 409);

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'TrainingAssignment',
            recordId: data.assignment_id,
            action: assignment ? 'UPDATE' : 'INSERT',
            changedBy: authUser.user_id,
            beforeValue: assignment ?? undefined,
            afterValue: data,
            reason: `Training completed: ${item.title}`,
        });

        return successResponse({
            assignment_id: data.assignment_id,
            completed_at: data.completed_at,
            status: 'completed',
            awaiting_signoff: awaitingSignoff(data, item),
        }, 'Marked as completed');
    } catch (err) {
        console.error('[training/me/item POST]', err);
        return errorResponse('Could not mark this training as completed.', 500);
    }
}
