import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { logAudit } from '@/lib/audit';
import { repriceTimesheet } from '@/lib/timesheet-reprice';
import { summariseRosteredShifts } from '@/lib/timesheet-engine';
import { getBusinessTimezone } from '@/lib/auth';
import { isLockedTimesheet, LOCKED_STATUS_FILTER } from '@/lib/timesheet-approved-lock';
import { fetchAllRows } from '@/lib/supabase-paginate';

/**
 * POST /api/timesheets/bulk/match-roster
 *
 * Set the worked window on many timesheets to the shift that was rostered.
 * Access: Owner, Manager
 *
 * Body: { "timesheet_ids": ["uuid", …] }
 *
 * WHAT IT IS FOR
 *   Attendance is where timesheets come from, and attendance is missing or wrong
 *   often enough to matter: someone forgets to clock out, the tablet is offline
 *   for a shift, a kitchen hand clocks in twenty minutes early and stands around.
 *   The decision in all of those cases is the same — pay the shift as it was
 *   rostered — and until now it meant opening each record and retyping the hours
 *   from the roster column sitting next to them.
 *
 * WHAT IT WRITES
 *   `actual_start`, `actual_end` and `actual_hours` are set from `rostered_start`,
 *   `rostered_end` and `rostered_hours`, and `break_hours` is zeroed.
 *
 *   Zeroing the break is not incidental. `rostered_hours` is the raw rostered
 *   SPAN (lib/timesheet-engine computes it as end − start, no deduction), so
 *   leaving a recorded break in place would produce a row claiming eight paid
 *   hours inside an eight-hour window that also contains half an hour of break —
 *   a record that contradicts itself. The previous values are in the audit entry.
 *
 * WHY A ROUTE RATHER THAN A LOOP IN THE CLIENT
 *   Same reason as the sibling PATCH: a fortnight is 50+ records, and fired as
 *   individual PUTs from a phone on a bad connection some land and some do not.
 *   It also keeps the guards — approval locks the row, the tenant scope, the
 *   repricing — in one place rather than in a client that cannot be trusted.
 *
 * THE MONEY MOVES WITH THE HOURS
 *   Every eligible row goes through the same `repriceTimesheet` that
 *   PUT /api/timesheets/[id] uses, so gross pay, hourly rate and rate type are
 *   recomputed under the day multipliers, evening overlay and midnight splitting
 *   that produced the original figure. A row whose repricing fails is skipped
 *   with its reason and left untouched — never written with stale pay.
 *
 * PARTIAL SUCCESS IS REPORTED, NOT HIDDEN
 *   Locked rows, rows with no rostered shift and rows that already match are each
 *   skipped with a reason and named in the response.
 */

/** Bounds the request. A pay period is far smaller than this. */
const MAX_BATCH = 200;

/** Two stored hour figures are "the same" if they agree to the stored precision. */
const sameHours = (a: number | null, b: number | null) =>
    Number(a ?? 0).toFixed(2) === Number(b ?? 0).toFixed(2);

/** Compare the stored `HH:mm:ss` wall-clock strings without re-parsing them. */
const sameTime = (a: string | null, b: string | null) =>
    String(a ?? '').slice(0, 8) === String(b ?? '').slice(0, 8);

type Row = {
    timesheet_id: string;
    business_id: string;
    employee_id: string;
    date: string;
    status: string | null;
    actual_start: string | null;
    actual_end: string | null;
    actual_hours: number | null;
    break_hours: number | null;
    rostered_start: string | null;
    rostered_end: string | null;
    rostered_hours: number | null;
    gross_pay: number | null;
    notes: string | null;
    paid_in_payroll_id?: string | null;
};

export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('timesheets', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json().catch(() => ({}));
        const { timesheet_ids } = body as { timesheet_ids?: unknown };

        if (!Array.isArray(timesheet_ids) || timesheet_ids.length === 0) {
            return errorResponse('Select at least one timesheet.', 400);
        }
        if (timesheet_ids.length > MAX_BATCH) {
            return errorResponse(`Please select at most ${MAX_BATCH} timesheets at a time.`, 400);
        }

        const ids = [...new Set(timesheet_ids.map(String))];
        const supabase = await createClient();

        // Business-scoped read decides eligibility. Anything not returned here
        // either does not exist or belongs to another tenant — both are "not
        // found" from the caller's side.
        const { data: existing, error: readError } = await supabase
            .from('TimeSheet')
            .select(`
                timesheet_id, business_id, employee_id, date, status,
                actual_start, actual_end, actual_hours, break_hours,
                rostered_start, rostered_end, rostered_hours, gross_pay, notes, paid_in_payroll_id
            `)
            .eq('business_id', authUser.business_id)
            .in('timesheet_id', ids);

        if (readError) {
            return errorResponse(`Could not read the selected timesheets: ${readError.message}`, 500);
        }

        const found = new Map<string, Row>((existing ?? []).map((t: Row) => [t.timesheet_id, t]));
        const skipped: Array<{ timesheet_id: string; reason: string }> = [];
        const eligible: Row[] = [];

        /*
          ROSTER_AUDIT 5.3 — pay from the roster as it is NOW, not from the
          snapshot taken when the timesheet was generated. A shift shortened,
          split or deleted after generation used to be paid at its old length.
          Only for rows this route may change (unapproved); approved rows are
          skipped below without being looked at.
        */
        const open = [...found.values()].filter(t => !isLockedTimesheet(t));
        const currentRoster = new Map<string, ReturnType<typeof summariseRosteredShifts>>();
        if (open.length > 0) {
            const dates = open.map(t => String(t.date).slice(0, 10)).sort();
            const employeeIds = [...new Set(open.map(t => t.employee_id))];

            // Paged: PostgREST caps a response at 1000 rows, and a truncated
            // roster would read as "shift removed" for everyone past the cap.
            type ShiftRow = { employee_id: string; shift_date: string; start_time: string; end_time: string };
            let shifts: ShiftRow[];
            try {
                shifts = await fetchAllRows<ShiftRow>(() => supabase
                    .from('Shift')
                    .select('shift_id, employee_id, shift_date, start_time, end_time')
                    .eq('business_id', authUser.business_id)
                    .eq('shift_status', 'published')
                    .in('employee_id', employeeIds)
                    .gte('shift_date', dates[0])
                    .lte('shift_date', `${dates[dates.length - 1]}T23:59:59`)
                    .order('shift_id'),
                'the current roster');
            } catch (e) {
                return errorResponse(`Could not read the current roster: ${e instanceof Error ? e.message : String(e)}`, 500);
            }

            const timezone = await getBusinessTimezone(authUser.business_id);
            const byKey = new Map<string, Array<{ start_time: string; end_time: string }>>();
            for (const s of shifts) {
                const key = `${s.employee_id}|${String(s.shift_date).slice(0, 10)}`;
                byKey.set(key, [...(byKey.get(key) ?? []), s]);
            }
            for (const t of open) {
                const key = `${t.employee_id}|${String(t.date).slice(0, 10)}`;
                currentRoster.set(t.timesheet_id, summariseRosteredShifts(byKey.get(key) ?? [], timezone));
            }
        }

        for (const id of ids) {
            const found_ts = found.get(id);

            if (!found_ts) {
                skipped.push({ timesheet_id: id, reason: 'Not found' });
                continue;
            }

            // Approval locks the record, exactly as it does for an edit through
            // PUT /api/timesheets/[id]. Reopen it first — that is auditable.
            // A row already paid in a payroll run is locked the same way.
            if (found_ts.status === 'approved' || found_ts.paid_in_payroll_id) {
                skipped.push({ timesheet_id: id, reason: 'Approved and locked' });
                continue;
            }
            // A rejection is a manager's decision too; reopen it first.
            if (isLockedTimesheet(found_ts)) {
                skipped.push({ timesheet_id: id, reason: 'Rejected and locked' });
                continue;
            }

            // The current roster replaces the stored snapshot. No published
            // shift that day any more means there is nothing to match.
            const roster = currentRoster.get(id);
            if (!roster) {
                skipped.push({
                    timesheet_id: id,
                    reason: found_ts.rostered_start
                        ? 'The rostered shift was removed after this timesheet was generated'
                        : 'No rostered shift for this day',
                });
                continue;
            }
            const ts: Row = { ...found_ts, ...roster };

            // Nothing to match against. This is the common one: a day generated
            // from attendance with no rostered shift behind it, where "as
            // rostered" has no meaning and zeroing the hours would be wrong.
            //
            // `rostered_hours` is checked as well as the window, and not merely
            // for tidiness: a row carrying a window but a null or zero duration
            // would price as zero paid hours, so a bad record would quietly wipe
            // someone's pay. Refusing it is the only safe reading.
            if (!ts.rostered_start || !ts.rostered_end || Number(ts.rostered_hours ?? 0) <= 0) {
                skipped.push({ timesheet_id: id, reason: 'No rostered shift for this day' });
                continue;
            }

            if (
                sameTime(ts.actual_start, ts.rostered_start) &&
                sameTime(ts.actual_end, ts.rostered_end) &&
                sameHours(ts.actual_hours, ts.rostered_hours) &&
                Number(ts.break_hours ?? 0) === 0
            ) {
                skipped.push({ timesheet_id: id, reason: 'Already matches the roster' });
                continue;
            }

            eligible.push(ts);
        }

        if (eligible.length === 0) {
            return successResponse(
                { updated: 0, skipped },
                'Nothing was changed — no selected timesheet has a roster to match, or they are locked.'
            );
        }

        /**
         * Priced and written one row at a time.
         *
         * Unlike the status PATCH, which sets the same value on every eligible
         * row and can do it in a single UPDATE, each row here gets its OWN
         * figures — a Sunday and a Tuesday of identical length are not the same
         * money. Repricing reads the employee's rate history and the public
         * holiday table per record, so this is a loop by nature.
         *
         * Sequential rather than Promise.all: 200 records would otherwise open
         * 200 concurrent connections through one Supabase client, and a bulk
         * convenience is not worth putting the pool under that.
         */
        let updatedCount = 0;

        const roleStr = authUser.role === 'custom' ? (authUser.role_name || 'custom') : authUser.role.toLowerCase();
        const nameStr = [authUser.first_name, authUser.last_name].filter(Boolean).join(' ') || authUser.email;
        const matchAttribution = `Manually matched with the roster by ${roleStr}: ${nameStr}`;

        for (const ts of eligible) {
            const rosteredHours = Number(ts.rostered_hours ?? 0);

            const updates: Record<string, unknown> = {
                // The current roster, which may differ from the stored snapshot.
                rostered_start: ts.rostered_start,
                rostered_end: ts.rostered_end,
                rostered_hours: ts.rostered_hours,
                actual_start: ts.rostered_start,
                actual_end: ts.rostered_end,
                actual_hours: Number(rosteredHours.toFixed(2)),
                // See the note at the top — `rostered_hours` is a raw span.
                break_hours: 0,
                notes: ts.notes ? `${ts.notes} · ${matchAttribution}` : matchAttribution,
                updated_at: new Date().toISOString(),
            };

            const repriced = await repriceTimesheet(supabase, ts, updates);

            // A row that cannot be repriced is left exactly as it was. Writing
            // the hours and leaving stale pay behind is the defect the repricing
            // exists to close, so it must not be reintroduced by a bulk path.
            if ('error' in repriced) {
                skipped.push({ timesheet_id: ts.timesheet_id, reason: repriced.error });
                continue;
            }
            Object.assign(updates, repriced.values);

            const { data: updatedRows, error: updateError } = await supabase
                .from('TimeSheet')
                .update(updates)
                .eq('timesheet_id', ts.timesheet_id)
                // Scoped on the write itself, not only on the read above.
                .eq('business_id', authUser.business_id)
                // Guarded at write time: a row approved, rejected or paid since
                // the read above matches nothing and is reported as skipped.
                .not('status', 'in', LOCKED_STATUS_FILTER)
                .is('paid_in_payroll_id', null)
                .select('timesheet_id');

            if (updateError) {
                skipped.push({ timesheet_id: ts.timesheet_id, reason: updateError.message });
                continue;
            }
            if (!updatedRows || updatedRows.length === 0) {
                skipped.push({ timesheet_id: ts.timesheet_id, reason: 'Approved, rejected or paid while this was running — left unchanged' });
                continue;
            }

            updatedCount += 1;

            /**
             * One audit row per timesheet, carrying the hours and the pay on both
             * sides — the same shape PUT /api/timesheets/[id] writes for a manual
             * correction, so matching the roster in bulk is not a cheaper way to
             * rewrite 200 records' pay without a trail.
             */
            await logAudit({
                businessId: authUser.business_id,
                tableName: 'TimeSheet',
                recordId: ts.timesheet_id,
                action: 'UPDATE',
                changedBy: authUser.user_id,
                beforeValue: {
                    actual_start: ts.actual_start,
                    actual_end: ts.actual_end,
                    actual_hours: ts.actual_hours,
                    break_hours: ts.break_hours,
                    gross_pay: ts.gross_pay,
                },
                afterValue: {
                    actual_start: updates.actual_start,
                    actual_end: updates.actual_end,
                    actual_hours: updates.actual_hours,
                    break_hours: updates.break_hours,
                    gross_pay: updates.gross_pay,
                },
                reason: matchAttribution,
            });
        }

        const message = skipped.length > 0
            ? `${updatedCount} timesheet${updatedCount === 1 ? '' : 's'} matched to the roster. ${skipped.length} skipped.`
            : `${updatedCount} timesheet${updatedCount === 1 ? '' : 's'} matched to the roster.`;

        return successResponse({ updated: updatedCount, skipped }, message);
    } catch (err) {
        console.error('[timesheets bulk match-roster POST]', err);
        return errorResponse('Could not match the selected timesheets to the roster. Nothing has been changed.', 500);
    }
}
