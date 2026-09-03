import { NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { requireRole } from '@/lib/auth';
import { requirePermission } from '@/lib/permissions';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { duplicateChecklistsBulk } from '@/lib/checklist-engine';

/**
 * POST /api/rosters/copy-shifts
 * 
 * Copies shifts from a source date range [source_from, source_to] 
 * to a target start date [target_start].
 * 
 * Payload: { source_from: string, source_to: string, target_start: string }
 */
export async function POST(request: NextRequest) {
    try {
        const authUser = await requirePermission('roster', 'write', 'owner', 'manager');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['source_from', 'source_to', 'target_start']);
        if (validationError) return errorResponse(validationError, 400);

        const { source_from, source_to, target_start, copy_tasks = true, keep_assigned = true } = body;
        const supabase = await createClient();

        // 1. Calculate offsets and range
        const dSourceFrom = new Date(source_from + 'T00:00:00Z');
        const dSourceTo = new Date(source_to + 'T00:00:00Z');
        const dTargetStart = new Date(target_start + 'T00:00:00Z');

        const offsetDays = Math.round((dTargetStart.getTime() - dSourceFrom.getTime()) / (1000 * 60 * 60 * 24));
        const durationDays = Math.round((dSourceTo.getTime() - dSourceFrom.getTime()) / (1000 * 60 * 60 * 24));

        const dTargetEnd = new Date(dTargetStart.getTime());
        dTargetEnd.setUTCDate(dTargetEnd.getUTCDate() + durationDays);
        const target_end = dTargetEnd.toISOString().split('T')[0];

        // 2. Parallelize: fetch source shifts, existing target roster, and existing target shifts in ONE network round-trip
        const [
            { data: sourceShifts, error: shiftError },
            { data: existingRoster, error: rosterFindError },
            { data: existingShifts, error: existingError }
        ] = await Promise.all([
            supabase
                .from('Shift')
                .select('*')
                .eq('business_id', authUser.business_id)
                .gte('shift_date', source_from)
                .lte('shift_date', source_to),
            supabase
                .from('Roster')
                .select('*')
                .eq('business_id', authUser.business_id)
                .eq('start_date', target_start)
                .eq('end_date', target_end)
                .maybeSingle(),
            supabase
                .from('Shift')
                .select('*, Employee(first_name, last_name)')
                .eq('business_id', authUser.business_id)
                .gte('shift_date', target_start)
                .lte('shift_date', target_end)
        ]);

        if (shiftError) return errorResponse('Failed to fetch source shifts', 500);
        if (!sourceShifts || sourceShifts.length === 0) {
            return errorResponse('No shifts found in the selected period to copy.', 400);
        }
        if (existingError) return errorResponse('Failed to check existing shifts', 500);

        // 3. Find or Create Target Roster
        let targetRoster = existingRoster;
        if (!targetRoster) {
            const { data: newRoster, error: newRosterError } = await supabase
                .from('Roster')
                .insert({
                    business_id: authUser.business_id,
                    start_date: target_start,
                    end_date: target_end,
                    status: 'draft',
                    created_by: authUser.user_id,
                })
                .select()
                .single();

            if (newRosterError) return errorResponse('Failed to create target roster', 500);
            targetRoster = newRoster;
        }

        // 4. Duplicate Shifts in Memory
        const successes: any[] = [];
        const sourceIds: string[] = [];
        const overlaps: string[] = [];

        // If target roster is published, inherit its published status
        const inheritedStatus = targetRoster.status === 'published' ? 'published' : 'draft';

        for (const s of sourceShifts) {
            const dateOnlyStr = s.shift_date.split('T')[0];
            const oldDate = new Date(dateOnlyStr + 'T00:00:00Z');
            const newDate = new Date(oldDate.getTime());
            newDate.setUTCDate(newDate.getUTCDate() + offsetDays);
            const newDateStr = newDate.toISOString().split('T')[0];

            // Timestamps: stitch original time to new date
            const oldStartTimePart = s.start_time.split('T')[1];
            const oldEndTimePart = s.end_time.split('T')[1];
            
            const ns = {
                business_id: authUser.business_id,
                roster_id: targetRoster.roster_id,
                employee_id: keep_assigned ? s.employee_id : null,
                shift_date: newDateStr,
                start_time: `${newDateStr}T${oldStartTimePart}`,
                end_time: `${newDateStr}T${oldEndTimePart}`,
                shift_type: s.shift_type,
                shift_status: inheritedStatus,
            };

            // Prevent duplicate shifts within the same batch
            const duplicateInBatch = successes.find((ns_item: any) =>
                ns_item.employee_id === ns.employee_id &&
                ns_item.shift_date === ns.shift_date &&
                ns_item.start_time === ns.start_time &&
                ns_item.end_time === ns.end_time
            );
            if (duplicateInBatch) {
                continue;
            }

            // Check for overlap if employee is assigned.
            // Compare the timestamps only: shift_date is a timestamp column, so the
            // API sees "2026-09-04T00:00:00" while ns.shift_date is "2026-09-04" —
            // an equality test on it never matched, which let every re-run of this
            // copy insert the same shifts again.
            if (ns.employee_id) {
                const conflict = existingShifts?.find((es: any) =>
                    es.employee_id === ns.employee_id &&
                    ns.start_time < es.end_time && ns.end_time > es.start_time
                );

                if (conflict) {
                    const empName = conflict.Employee ? `${conflict.Employee.first_name} ${conflict.Employee.last_name}` : 'Employee';
                    const d = new Date(conflict.start_time);
                    const dayStr = d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' });
                    const timeStr = `${d.toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false })} to ${new Date(conflict.end_time).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
                    
                    overlaps.push(`Overlap detected! ${empName} already working on ${dayStr} ${timeStr}`);
                    continue;
                }
            } else {
                // Unassigned shifts have no employee to clash with, so guard against
                // exact duplicates instead: same slot already open on that day.
                const duplicate = existingShifts?.find((es: any) =>
                    !es.employee_id && es.start_time === ns.start_time && es.end_time === ns.end_time
                );
                if (duplicate) {
                    const d = new Date(duplicate.start_time);
                    const dayStr = d.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short' });
                    overlaps.push(`Skipped: an unassigned ${ns.start_time.split('T')[1]?.substring(0, 5)}–${ns.end_time.split('T')[1]?.substring(0, 5)} shift already exists on ${dayStr}`);
                    continue;
                }
            }

            successes.push(ns);
            sourceIds.push(s.shift_id);
        }

        const newShiftIds: string[] = [];
        if (successes.length > 0) {
            const { data: insertedShifts, error: insertError } = await supabase
                .from('Shift')
                .insert(successes)
                .select('shift_id');
            
            if (insertError) return errorResponse('Failed to copy shifts', 500);
            if (insertedShifts) {
                newShiftIds.push(...insertedShifts.map((s: any) => s.shift_id));
                
                // Copy checklist tasks in bulk if requested
                if (copy_tasks) {
                    const mappings = insertedShifts.map((ns: any, idx: number) => ({
                        sourceShiftId: sourceIds[idx],
                        targetShiftId: ns.shift_id
                    }));
                    await duplicateChecklistsBulk(mappings, authUser.business_id, supabase)
                        .catch(err => console.error('[Checklist] Bulk duplication failed:', err));
                }
            }
        }

        return successResponse({
            roster: targetRoster,
            copiedCount: successes.length,
            overlapCount: overlaps.length,
            overlapDetails: overlaps,
            newShiftIds: newShiftIds
        }, `Shifts copied: ${successes.length} successfully, ${overlaps.length} skipped.`);

    } catch (err) {
        console.error('Copy shifts error:', err);
        return errorResponse('Internal server error', 500);
    }
}
