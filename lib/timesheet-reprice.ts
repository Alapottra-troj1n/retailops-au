import { createClient } from '@/lib/supabase/server';
import { priceIntervals, rateTypeFor } from '@/lib/timesheet-engine';
import { resolveRateForDate } from '@/lib/rate-history';
import { createBusinessTimestamp, resolveTimezone } from '@/lib/timezone-utils';

/* ============================================
   Repricing a corrected timesheet

   Lifted out of app/api/timesheets/[id]/route.ts unchanged when a second caller
   appeared: the bulk "match rostered hours" route rewrites the worked window on
   many records at once and has exactly the same obligation to move the money
   with it. Leaving the helper private to one route would have meant a second
   copy of the pay formula, which is the specific thing its own note warns about.
   ============================================ */

/** A stored timesheet row, limited to what repricing reads. */
export type TimesheetRow = {
    timesheet_id: string;
    business_id: string;
    employee_id: string;
    date: string;
    actual_start: string | null;
    actual_end: string | null;
    actual_hours: number | null;
    break_hours: number | null;
};

/**
 * Recompute `gross_pay`, `hourly_rate` and `rate_type` for a timesheet whose
 * hours have been corrected.
 *
 * Uses the engine's own `priceIntervals` / `rateTypeFor` and the shared
 * `resolveRateForDate`, so a corrected row is priced exactly as generation would
 * have priced it — day multipliers, evening overlay and midnight splitting
 * included. Reimplementing any of that here would put a second copy of the pay
 * formula in the codebase, which is how these two engines drifted before.
 */
export async function repriceTimesheet(
    supabase: Awaited<ReturnType<typeof createClient>>,
    current: TimesheetRow,
    updates: Record<string, unknown>
): Promise<{ values: Record<string, unknown> } | { error: string }> {
    const date = String(current.date).slice(0, 10);

    const pick = <T,>(field: string, fallback: T): T =>
        (field in updates ? updates[field] as T : fallback);

    const startTime = pick<string | null>('actual_start', current.actual_start);
    const endTime = pick<string | null>('actual_end', current.actual_end);
    const breakHours = Number(pick<number | null>('break_hours', current.break_hours) ?? 0);

    // Nothing to price against. A row with no worked window is a $0 record row
    // (Absent / On Leave); leave it alone rather than inventing a figure.
    if (!startTime || !endTime) return { values: {} };

    const { data: employee, error: empError } = await supabase
        .from('Employee')
        .select(`
            employee_id,
            Business:business_id(timezone),
            EmployeeRateHistory(weekday_rate, saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_rate, evening_start_time, evening_end_time, effective_from, effective_to)
        `)
        .eq('employee_id', current.employee_id)
        .eq('business_id', current.business_id)
        .single();

    // Repricing must not fail open. Writing the hours while leaving stale pay in
    // place is the exact defect this exists to close, so refuse the edit instead.
    if (empError || !employee) {
        return { error: 'Could not load the employee pay rates needed to reprice this timesheet.' };
    }

    const businessRel = (employee as Record<string, unknown>).Business;
    const business = Array.isArray(businessRel) ? businessRel[0] : businessRel;
    const timezone = resolveTimezone((business as { timezone?: string | null } | undefined)?.timezone);

    const { data: holidayRows } = await supabase
        .from('PublicHoliday')
        .select('date')
        .eq('business_id', current.business_id)
        .gte('date', date)
        .lte('date', getNextDateString(date));

    const publicHolidays = (holidayRows ?? []).map((h: { date: string }) => h.date);

    // Stored as business-local wall-clock "HH:mm:ss" — the same convention
    // processDay writes them in — so they are re-anchored in the business's zone,
    // never the server's.
    const start = new Date(createBusinessTimestamp(date, String(startTime).slice(0, 5), timezone));
    let end = new Date(createBusinessTimestamp(date, String(endTime).slice(0, 5), timezone));

    // An end at or before the start is an overnight shift, not a negative one.
    if (end <= start) end = new Date(createBusinessTimestamp(getNextDateString(date), String(endTime).slice(0, 5), timezone));

    const spanHours = Math.max(0, (end.getTime() - start.getTime()) / 3_600_000);

    // An explicitly supplied `actual_hours` is the manager's correction and wins;
    // otherwise the paid duration is the span less the logged breaks.
    const paidHours = 'actual_hours' in updates
        ? Math.max(0, Number(updates.actual_hours) || 0)
        : Math.max(0, spanHours - breakHours);

    if (!Number.isFinite(paidHours)) {
        return { error: 'actual_hours must be a number.' };
    }

    // Priced from the start instant forward for the paid duration, so the day and
    // evening banding follow where the work actually sat in the clock.
    const paidEnd = new Date(start.getTime() + paidHours * 3_600_000);
    const resolved = resolveRateForDate(
        (employee as { EmployeeRateHistory?: unknown }).EmployeeRateHistory,
        date
    );

    const { grossPay } = priceIntervals(
        paidHours > 0 ? [{ start, end: paidEnd }] : [],
        resolved.rate,
        timezone,
        publicHolidays
    );

    return {
        values: {
            actual_hours: Number(paidHours.toFixed(2)),
            gross_pay: Number(grossPay.toFixed(2)),
            hourly_rate: Number(resolved.rate?.weekday_rate ?? 0),
            rate_type: rateTypeFor(start, timezone, publicHolidays),
        },
    };
}

/** Calendar-label arithmetic, in UTC so it cannot drift on a host behind UTC. */
export function getNextDateString(dateStr: string): string {
    const d = new Date(`${dateStr}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().split('T')[0];
}

