import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getBusinessTimezone } from '@/lib/auth';
import { requireAnyPermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { getDateInTimezone } from '@/lib/timezone-utils';
import { duplicateChecklistsBulk } from '@/lib/checklist-engine';

const DAY_MS = 86_400_000;

interface ShiftRow {
    shift_id: string;
    employee_id: string | null;
    roster_id: string | null;
    shift_date: string;
    start_time: string;
    end_time: string;
    shift_type: string;
    shift_status: string;
}

interface ExistingShift {
    shift_id: string;
    employee_id: string | null;
    shift_date: string;
    start_time: string;
    end_time: string;
    Employee: { first_name: string | null; last_name: string | null } | null;
}

interface NewShiftRow {
    business_id: string;
    roster_id: string;
    employee_id: string | null;
    shift_date: string;
    start_time: string;
    end_time: string;
    shift_type: string;
    shift_status: 'draft';
}
const MAX_IDS = 200;

const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (dateStr: string, days: number) => {
    const d = new Date(dateStr + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + days);
    return isoDate(d);
};
const daysBetween = (from: string, to: string) =>
    Math.round((new Date(to + 'T00:00:00Z').getTime() - new Date(from + 'T00:00:00Z').getTime()) / DAY_MS);
/** Monday of the week containing `dateStr` (Mon–Sun weeks, like POST /api/shift). */
const mondayOf = (dateStr: string) => {
    const day = new Date(dateStr + 'T00:00:00Z').getUTCDay();
    return addDays(dateStr, day === 0 ? -6 : 1 - day);
};

/**
 * POST /api/shift/copy-many
 *
 * Copies a hand-picked set of shifts (any days, any employees) so that the
 * EARLIEST selected shift lands on `target_start`; every other copy keeps its
 * offset in days from that one, and every copy keeps its start/end times.
 *
 * Body:
 * {
 *   "ids": ["uuid", ...],           // shifts to copy (max 200)
 *   "target_start": "2026-09-14",   // where the earliest selected shift goes
 *   "employee_id": "uuid" | null,   // optional: assign every copy to this person
 *                                    // (omit to keep each shift's own employee)
 *   "copy_tasks": true               // optional: duplicate checklist snapshots (default true)
 * }
 *
 * Copies are always created as DRAFTS so the roster can be reviewed and
 * published deliberately — a bulk copy into a live roster must not notify
 * anyone by accident. Copies that would overlap an existing shift for the same
 * employee are skipped and reported, mirroring /api/rosters/copy-shifts.
 *
 * Response mirrors copy-shifts so the roster's result/undo modal can be reused:
 * { copiedCount, overlapCount, overlapDetails, newShiftIds, targetStart, targetEnd }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requireAnyPermission(['roster', 'shifts'], 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['ids', 'target_start']);
        if (validationError) return errorResponse(validationError, 400);

        const { ids, target_start, copy_tasks = true } = body;
        const employeeOverride: string | null =
            typeof body.employee_id === 'string' && body.employee_id.trim() !== '' ? body.employee_id : null;

        if (!Array.isArray(ids) || ids.length === 0) {
            return errorResponse('Select at least one shift to copy.', 400);
        }
        if (ids.length > MAX_IDS) {
            return errorResponse(`You can copy up to ${MAX_IDS} shifts at a time.`, 400);
        }
        if (typeof target_start !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(target_start)) {
            return errorResponse('target_start must be a date in YYYY-MM-DD format.', 400);
        }

        const supabase = await createClient();

        const { data: sourceShifts, error: sourceError } = await supabase
            .from('Shift')
            .select('*')
            .eq('business_id', authUser.business_id)
            .in('shift_id', ids);

        if (sourceError) return errorResponse('Failed to load the selected shifts', 500);
        if (!sourceShifts || sourceShifts.length === 0) {
            return errorResponse('None of the selected shifts could be found.', 404);
        }

        const shiftsToCopy = sourceShifts as ShiftRow[];
        const dateOf = (s: ShiftRow): string => s.shift_date.split('T')[0];
        const earliest = shiftsToCopy.map(dateOf).sort()[0];
        const offsetDays = daysBetween(earliest, target_start);

        if (offsetDays === 0 && !employeeOverride) {
            return errorResponse('Pick a different day, or a different employee, to copy the selected shifts to.', 400);
        }

        // Where the copies will land (inclusive), allowing for overnight shifts.
        type Planned = { source: ShiftRow; newDate: string; start_time: string; end_time: string; employee_id: string | null };
        const planned: Planned[] = shiftsToCopy.map((s) => {
            const startPart = s.start_time.split('T')[1];
            const endPart = s.end_time.split('T')[1];
            const spanDays = Math.max(0, daysBetween(s.start_time.split('T')[0], s.end_time.split('T')[0]));
            const newDate = addDays(dateOf(s), offsetDays);
            return {
                source: s,
                newDate,
                start_time: `${newDate}T${startPart}`,
                end_time: `${addDays(newDate, spanDays)}T${endPart}`,
                employee_id: employeeOverride ?? s.employee_id,
            };
        });
        const targetStart = planned.map(p => p.newDate).sort()[0];
        const targetEnd = planned.map(p => p.end_time.split('T')[0]).sort().at(-1) as string;

        const tz = await getBusinessTimezone(authUser.business_id);
        const todayBusiness = getDateInTimezone(new Date().toISOString(), tz);
        if (targetStart < todayBusiness) {
            return errorResponse('Cannot copy shifts into the past.', 400);
        }

        // ── Roster linkage: reuse the roster covering the target, expanding it if
        //    needed; otherwise create a Mon–Sun roster around the copies.
        const { data: existingRoster } = await supabase
            .from('Roster')
            .select('*')
            .eq('business_id', authUser.business_id)
            .lte('start_date', targetEnd)
            .gte('end_date', targetStart)
            .order('start_date', { ascending: true })
            .limit(1)
            .maybeSingle();

        let targetRoster = existingRoster;
        if (targetRoster) {
            const newStart = targetStart < targetRoster.start_date ? targetStart : targetRoster.start_date;
            const newEnd = targetEnd > targetRoster.end_date ? targetEnd : targetRoster.end_date;
            if (newStart !== targetRoster.start_date || newEnd !== targetRoster.end_date) {
                await supabase
                    .from('Roster')
                    .update({ start_date: newStart, end_date: newEnd, updated_at: new Date().toISOString() })
                    .eq('roster_id', targetRoster.roster_id);
            }
        } else {
            const { data: newRoster, error: rosterError } = await supabase
                .from('Roster')
                .insert({
                    business_id: authUser.business_id,
                    start_date: mondayOf(targetStart),
                    end_date: addDays(mondayOf(targetEnd), 6),
                    status: 'draft',
                    created_by: authUser.user_id,
                })
                .select()
                .single();
            if (rosterError || !newRoster) return errorResponse('Failed to create the target roster', 500);
            targetRoster = newRoster;
        }

        // ── Overlap check against what is already rostered in the target range
        //    (assigned and unassigned alike, so unassigned copies can be de-duplicated).
        const { data: existingData, error: existingError } = await supabase
            .from('Shift')
            .select('shift_id, employee_id, shift_date, start_time, end_time, Employee(first_name, last_name)')
            .eq('business_id', authUser.business_id)
            .gte('shift_date', addDays(targetStart, -1)) // an overnight shift the day before can still overlap
            .lte('shift_date', targetEnd);
        if (existingError) return errorResponse('Failed to check existing shifts', 500);
        const existingShifts = (existingData ?? []) as unknown as ExistingShift[];

        const rows: NewShiftRow[] = [];
        const sourceIds: string[] = [];
        const overlaps: string[] = [];

        for (const p of planned) {
            const row: NewShiftRow = {
                business_id: authUser.business_id,
                roster_id: targetRoster.roster_id,
                employee_id: p.employee_id,
                shift_date: p.newDate,
                start_time: p.start_time,
                end_time: p.end_time,
                shift_type: p.source.shift_type,
                shift_status: 'draft',
            };

            const duplicateInBatch = rows.some(r =>
                r.employee_id === row.employee_id && r.start_time === row.start_time && r.end_time === row.end_time
            );
            if (duplicateInBatch) continue;

            if (row.employee_id) {
                const conflict = existingShifts.find((es) =>
                    es.employee_id === row.employee_id &&
                    row.start_time < es.end_time && row.end_time > es.start_time
                );
                if (conflict) {
                    const emp = conflict.Employee;
                    const name = emp ? `${emp.first_name ?? ''} ${emp.last_name ?? ''}`.trim() || 'Employee' : 'Employee';
                    const start = new Date(conflict.start_time);
                    const dayStr = start.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' });
                    const timeStr = `${conflict.start_time.split('T')[1]?.substring(0, 5)} to ${conflict.end_time.split('T')[1]?.substring(0, 5)}`;
                    overlaps.push(`Overlap detected! ${name} already working on ${dayStr} ${timeStr}`);
                    continue;
                }
            } else {
                const duplicate = existingShifts.find((es) =>
                    !es.employee_id && es.start_time === row.start_time && es.end_time === row.end_time
                );
                if (duplicate) {
                    const dayStr = new Date(duplicate.start_time).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' });
                    overlaps.push(`Skipped: an unassigned ${row.start_time.split('T')[1]?.substring(0, 5)}–${row.end_time.split('T')[1]?.substring(0, 5)} shift already exists on ${dayStr}`);
                    continue;
                }
            }

            rows.push(row);
            sourceIds.push(p.source.shift_id);
        }

        const newShiftIds: string[] = [];
        if (rows.length > 0) {
            const { data: inserted, error: insertError } = await supabase
                .from('Shift')
                .insert(rows)
                .select('shift_id');
            if (insertError) return errorResponse('Failed to copy shifts', 500);

            if (inserted) {
                newShiftIds.push(...inserted.map((s: { shift_id: string }) => s.shift_id));
                if (copy_tasks) {
                    const mappings = inserted.map((ns: { shift_id: string }, idx: number) => ({
                        sourceShiftId: sourceIds[idx],
                        targetShiftId: ns.shift_id,
                    }));
                    await duplicateChecklistsBulk(mappings, authUser.business_id, supabase)
                        .catch(err => console.error('[Checklist] Bulk duplication failed:', err));
                }
            }
        }

        return successResponse({
            roster: targetRoster,
            copiedCount: rows.length,
            overlapCount: overlaps.length,
            overlapDetails: overlaps,
            newShiftIds,
            targetStart,
            targetEnd,
        }, `Shifts copied: ${rows.length} successfully, ${overlaps.length} skipped.`);
    } catch (err) {
        console.error('Copy selected shifts error:', err);
        return errorResponse('Internal server error', 500);
    }
}
