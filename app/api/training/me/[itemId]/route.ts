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
    effectiveDueDate,
    gradeQuiz,
    isForRole,
    loadPerson,
    publicQuiz,
    recordCompletion,
    refresherDate,
    toEmbedUrl,
    type TrainingAssignment,
    type TrainingItem,
} from '@/lib/training-engine';

/**
 * The item and the caller's assignment for it, if the caller may see it:
 * assigned to them, or meant for their role — and active either way (AC2, AC9).
 * A sensitive item is never "for everyone" (see isForRole).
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

    const timezone = await getBusinessTimezone(bid);
    return {
        authUser, db, employeeId, timezone,
        today: businessToday(timezone),
        item: item as TrainingItem,
        assignment: assignment as TrainingAssignment | null,
    };
}

/**
 * GET /api/training/me/[itemId]
 *
 * The training detail page (PDF §8, AC3): the item, an `embed_url` for an
 * iframe where YouTube / Google Drive allow it (null otherwise — open `url`
 * in a new tab), checklist lines, the quiz WITHOUT its answers, and where the
 * caller stands — including when a refresher is next due.
 *
 * Opening a sensitive item is written to AuditLog (PDF §10).
 *
 * Access: anyone signed in with a staff profile, for items they may see.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ itemId: string }> }) {
    try {
        const loaded = await loadForCaller((await params).itemId);
        if ('error' in loaded) return loaded.error;
        const { authUser, db, item, assignment, today, timezone } = loaded;

        let category: string | null = null;
        if (item.category_id) {
            const { data } = await db.from('TrainingCategory').select('name').eq('category_id', item.category_id).eq('business_id', authUser.business_id).maybeSingle();
            category = data?.name ?? null;
        }

        if (item.is_sensitive) {
            await logAudit({
                businessId: authUser.business_id,
                tableName: 'TrainingItem',
                recordId: item.item_id,
                action: 'UPDATE',
                changedBy: authUser.user_id,
                reason: `Sensitive training opened: ${item.title}`,
            });
        }

        const status = assignment ? assignmentStatus(assignment, today, item, timezone) : null;
        const quiz = item.quiz ?? [];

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
            is_sensitive: !!item.is_sensitive,
            retrain_months: item.retrain_months ?? null,
            quiz: publicQuiz(quiz),
            quiz_pass_percent: quiz.length > 0 ? item.quiz_pass_percent ?? 80 : null,
            assignment: assignment
                ? {
                    assignment_id: assignment.assignment_id,
                    assigned_date: assignment.assigned_date,
                    due_date: effectiveDueDate(assignment, item, timezone),
                    completed_at: assignment.completed_at,
                    status,
                    awaiting_signoff: awaitingSignoff(assignment, item),
                    signed_off_at: assignment.signed_off_at,
                    quiz_score: assignment.quiz_score ?? null,
                    refresher_date: refresherDate(assignment, item, timezone),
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
 * Body:
 *   checklist  { checked: number } — every line must be ticked
 *   quiz       { answers: number[] } — one chosen option per question. Marked
 *              here, never in the browser. Below the pass mark nothing is
 *              completed and the reply is { passed: false, score, wrong }.
 *
 * A completed item can be completed again only when its refresher is due
 * (migration 055). That starts a new round: a new completed date, and any
 * sign-off is cleared because it was for the old one. Every completion is
 * also kept in TrainingCompletion, so the earlier proof is not lost.
 *
 * Access: anyone signed in with a staff profile, for items they may see.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ itemId: string }> }) {
    try {
        const loaded = await loadForCaller((await params).itemId);
        if ('error' in loaded) return loaded.error;
        const { authUser, db, employeeId, item, assignment, today, timezone } = loaded;

        const status = assignment ? assignmentStatus(assignment, today, item, timezone) : null;
        const isRefresher = assignment?.status === 'completed';
        if (isRefresher && status === 'completed') return errorResponse('You have already completed this training.', 409);

        const body = await request.json().catch(() => ({}));

        if (item.content_type === 'checklist') {
            const lines = checklistLines(item.steps).length;
            if (Number(body.checked) < lines) return errorResponse('Tick every item on the checklist first.', 400);
        }

        let quizScore: number | null = null;
        const quiz = item.quiz ?? [];
        if (quiz.length > 0) {
            const result = gradeQuiz(quiz, body.answers, item.quiz_pass_percent ?? 80);
            quizScore = result.score;
            if (assignment) {
                // Counted whether or not they passed, so a manager can see who struggled.
                await db.from('TrainingAssignment')
                    .update({ quiz_attempts: (assignment.quiz_attempts ?? 0) + 1, ...(result.passed ? {} : { quiz_score: result.score }) })
                    .eq('assignment_id', assignment.assignment_id)
                    .eq('business_id', authUser.business_id);
            }
            if (!result.passed) {
                // A normal reply, not an error: the page needs `wrong` to mark
                // the questions, and the API client drops data from errors.
                return successResponse({
                    passed: false,
                    score: result.score,
                    pass_percent: item.quiz_pass_percent ?? 80,
                    wrong: result.wrong,
                }, 'Not passed yet');
            }
        }

        const now = new Date().toISOString();
        const done = { status: 'completed', completed_at: now, ...(quizScore !== null ? { quiz_score: quizScore } : {}) };

        const { data, error } = assignment
            ? await db
                .from('TrainingAssignment')
                // A refresher clears the old sign-off: it was for the earlier completion.
                .update(isRefresher ? { ...done, signed_off_by: null, signed_off_at: null } : done)
                .eq('assignment_id', assignment.assignment_id)
                .eq('business_id', authUser.business_id)
                // Matches the state read above, so a double tap completes once.
                .eq('status', assignment.status)
                .filter('completed_at', assignment.completed_at ? 'eq' : 'is', assignment.completed_at ?? null)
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
                    ...done,
                })
                .select('*')
                .maybeSingle();
        if (error) {
            if (error.code === '23505') return errorResponse('You have already completed this training.', 409);
            return errorResponse(error.message, 400);
        }
        if (!data) return errorResponse('You have already completed this training.', 409);

        await recordCompletion(db, {
            business_id: authUser.business_id,
            assignment_id: data.assignment_id,
            item_id: item.item_id,
            employee_id: employeeId,
            completed_at: data.completed_at,
            item_version: item.version,
            quiz_score: quizScore,
        });

        await logAudit({
            businessId: authUser.business_id,
            tableName: 'TrainingAssignment',
            recordId: data.assignment_id,
            action: assignment ? 'UPDATE' : 'INSERT',
            changedBy: authUser.user_id,
            beforeValue: assignment ?? undefined,
            afterValue: data,
            reason: `${isRefresher ? 'Refresher completed' : 'Training completed'}: ${item.title}${quizScore !== null ? ` (quiz ${quizScore}%)` : ''}`,
        });

        return successResponse({
            passed: true,
            assignment_id: data.assignment_id,
            completed_at: data.completed_at,
            status: 'completed',
            quiz_score: quizScore,
            awaiting_signoff: awaitingSignoff(data, item),
        }, 'Marked as completed');
    } catch (err) {
        console.error('[training/me/item POST]', err);
        return errorResponse('Could not mark this training as completed.', 500);
    }
}
