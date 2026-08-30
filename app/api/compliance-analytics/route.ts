import { NextRequest } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { requireAnyPermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';

/**
 * GET /api/compliance-analytics?days=30
 *
 * Aggregate view of compliance-log performance: how many logs were submitted,
 * how many failed validation, how many are still waiting on a manager, and how
 * many were due and never filled in.
 *
 * Access: Owner, Manager, Supervisor
 *
 * WHY A SEPARATE ROUTE FROM /api/analytics/compliance
 *   That name is already taken by something unrelated — it scores PAYROLL
 *   compliance readiness (ABN present, Xero connected, overdue timesheets) and
 *   is owner-only under the `analytics` module. Nothing there concerns
 *   compliance LOGS. Reusing it would have merged two different meanings of the
 *   word behind one URL.
 *
 * WHY THE COUNTING IS DONE HERE AND NOT IN SQL
 *   PostgREST cannot express these groupings without a database view or an RPC.
 *   The row sets are bounded by the date window and carry only the columns
 *   counted, so this stays a handful of narrow reads rather than the report
 *   endpoint's deep embed.
 */
export async function GET(request: NextRequest) {
    try {
        const authUser = await requireAnyPermission(
            ['compliance', 'approvals', 'analytics'],
            'read',
            'owner',
            'manager',
            'supervisor'
        );
        if (!authUser) return errorResponse('Unauthorized', 401);

        const { searchParams } = new URL(request.url);
        const requestedDays = Number(searchParams.get('days'));
        const days =
            Number.isFinite(requestedDays) && requestedDays > 0
                ? Math.min(Math.trunc(requestedDays), 365)
                : 30;

        const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
        const supabase = createAdminClient();
        const businessId = authUser.business_id;

        const [templatesRes, submissionsRes, valuesRes, missedRes] = await Promise.all([
            supabase
                .from('ComplianceLogTemplate')
                .select('template_id, name')
                .eq('business_id', businessId)
                .eq('is_archived', false),

            supabase
                .from('ComplianceSubmission')
                .select('submission_id, template_id, user_id, status, submitted_at')
                .eq('business_id', businessId)
                .gte('submitted_at', since),

            // Only the invalid ones — this is the failure count, and asking for
            // every value of every submission would be the report endpoint's
            // payload for a number.
            supabase
                .from('ComplianceSubmissionValue')
                .select('submission_id, ComplianceSubmission!inner(business_id, submitted_at)')
                .eq('is_valid', false)
                .eq('ComplianceSubmission.business_id', businessId)
                .gte('ComplianceSubmission.submitted_at', since),

            // Due and never filled in: still pending on a shift that has ended.
            // Same rule the overdue cron uses.
            supabase
                .from('ShiftChecklistItem')
                .select('checklist_item_id, compliance_template_id, Shift:shift_id(end_time, shift_status)')
                .eq('business_id', businessId)
                .eq('item_type', 'compliance_log')
                .eq('status', 'pending')
                .not('compliance_template_id', 'is', null),
        ]);

        if (templatesRes.error) throw templatesRes.error;
        if (submissionsRes.error) throw submissionsRes.error;

        const templates = templatesRes.data ?? [];
        const submissions = submissionsRes.data ?? [];
        const nowIso = new Date().toISOString();

        const failedSubmissionIds = new Set(
            (valuesRes.data ?? []).map((v: any) => v.submission_id)
        );

        const missed = (missedRes.data ?? []).filter((i: any) => {
            const shift = i.Shift;
            return shift && shift.shift_status !== 'draft' && shift.end_time <= nowIso;
        });

        const templateName = new Map(templates.map((t: any) => [t.template_id, t.name]));

        // ── Headline figures ────────────────────────────────────────────────
        const total = submissions.length;
        const failed = submissions.filter((s: any) => failedSubmissionIds.has(s.submission_id)).length;
        const pending = submissions.filter((s: any) => s.status === 'pending_approval').length;
        const rejected = submissions.filter((s: any) => s.status === 'rejected').length;
        const passRate = total > 0 ? Math.round(((total - failed) / total) * 100) : null;

        // ── Per template ────────────────────────────────────────────────────
        const perTemplate = templates.map((t: any) => {
            const mine = submissions.filter((s: any) => s.template_id === t.template_id);
            const mineFailed = mine.filter((s: any) => failedSubmissionIds.has(s.submission_id)).length;
            const mineMissed = missed.filter((i: any) => i.compliance_template_id === t.template_id).length;

            return {
                template_id: t.template_id,
                name: t.name,
                submitted: mine.length,
                failed: mineFailed,
                missed: mineMissed,
                pass_rate: mine.length > 0 ? Math.round(((mine.length - mineFailed) / mine.length) * 100) : null,
            };
        }).sort((a, b) => b.submitted - a.submitted);

        // ── Per person ──────────────────────────────────────────────────────
        const byUser = new Map<string, { submitted: number; failed: number }>();
        for (const s of submissions) {
            if (!s.user_id) continue;
            const entry = byUser.get(s.user_id) ?? { submitted: 0, failed: 0 };
            entry.submitted += 1;
            if (failedSubmissionIds.has(s.submission_id)) entry.failed += 1;
            byUser.set(s.user_id, entry);
        }

        const userIds = [...byUser.keys()];
        const names = new Map<string, string>();
        if (userIds.length > 0) {
            const [users, employees] = await Promise.all([
                supabase.from('User').select('user_id, first_name, last_name').in('user_id', userIds),
                supabase.from('Employee').select('user_id, first_name, last_name').in('user_id', userIds),
            ]);
            for (const u of users.data ?? []) {
                names.set(u.user_id, `${u.first_name ?? ''} ${u.last_name ?? ''}`.trim());
            }
            // Employee wins: a plain employee has no User row at all, and where
            // both exist the Employee record is the staff-facing name.
            for (const e of employees.data ?? []) {
                if (e.user_id) names.set(e.user_id, `${e.first_name ?? ''} ${e.last_name ?? ''}`.trim());
            }
        }

        const perUser = userIds
            .map((id) => ({
                user_id: id,
                name: names.get(id) || 'Unknown',
                submitted: byUser.get(id)!.submitted,
                failed: byUser.get(id)!.failed,
            }))
            .sort((a, b) => b.submitted - a.submitted);

        // ── Daily trend, oldest first ───────────────────────────────────────
        const byDay = new Map<string, { submitted: number; failed: number }>();
        for (let d = days - 1; d >= 0; d--) {
            const key = new Date(Date.now() - d * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
            byDay.set(key, { submitted: 0, failed: 0 });
        }
        for (const s of submissions) {
            const key = String(s.submitted_at).split('T')[0];
            const entry = byDay.get(key);
            if (!entry) continue;
            entry.submitted += 1;
            if (failedSubmissionIds.has(s.submission_id)) entry.failed += 1;
        }
        const trend = [...byDay.entries()].map(([date, v]) => ({ date, ...v }));

        return successResponse(
            {
                window_days: days,
                totals: {
                    submitted: total,
                    failed,
                    pending_approval: pending,
                    rejected,
                    missed: missed.length,
                    pass_rate: passRate,
                },
                per_template: perTemplate,
                per_user: perUser,
                trend,
            },
            `Compliance analytics for the last ${days} day(s)`
        );
    } catch (err: any) {
        console.error('Compliance analytics error:', err);
        return errorResponse(err?.message || 'Internal server error', 500);
    }
}
