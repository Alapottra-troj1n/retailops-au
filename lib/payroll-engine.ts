import { createClient } from '@/lib/supabase/server';
import { PayrollInsert, PayrollLineInsert } from '@/types/database';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { resolveRateForDate } from '@/lib/rate-history';
import { loadTimesheetSettings, calculateSuper } from '@/lib/timesheet-settings';

/** Read every row, reporting failures rather than treating them as "no data". */
const readAll = <T = any>(buildQuery: () => any, label: string) =>
    fetchAllRows<T>(buildQuery, label, 'Payroll generation failed reading');

/**
 * Aggregates approved timesheets and approved leave into a Payroll record.
 */
export async function generatePayroll(
    businessId: string,
    periodStart: string, // YYYY-MM-DD
    periodEnd: string    // YYYY-MM-DD
) {
    const supabase = await createClient();

    // 0. Prevent duplicate payroll for the same period
    const { data: existing, error: existingError } = await supabase
        .from('Payroll')
        .select('payroll_id')
        .eq('business_id', businessId)
        .eq('period_start', periodStart)
        .eq('period_end', periodEnd)
        .limit(1);

    if (existingError) throw new Error(`Payroll generation failed reading existing runs: ${existingError.message}`);
    if (existing && existing.length > 0) {
        throw new Error('Payroll for this period already exists.');
    }

    // 1. Fetch Approved Timesheets
    //
    // `paid_in_payroll_id IS NULL` makes WORKED HOURS idempotent (migration 009),
    // the same way migration 008 did for leave. The duplicate-period guard above
    // is an EXACT match on (period_start, period_end), so it does nothing about
    // OVERLAPPING periods: generating 1-14 Aug and then 8-21 Aug passed the guard
    // and paid 8-14 Aug a second time. Nothing marked a timesheet as settled, so
    // worked hours were re-payable indefinitely.
    //
    // The column is ON DELETE SET NULL, so genuinely deleting a payroll releases
    // its timesheets for repayment — matching the leave behaviour exactly.
    const timesheets = await readAll(() => supabase
        .from('TimeSheet')
        .select('*')
        .eq('business_id', businessId)
        .eq('status', 'approved')
        .is('paid_in_payroll_id', null)
        .gte('date', periodStart)
        .lte('date', periodEnd), 'approved timesheets');

    // 1.1 Fetch Approved Leave
    //
    // OVERLAP, not containment. This was
    //   .gte('start_date', periodStart).lte('end_date', periodEnd)
    // which requires the leave to sit entirely inside the period, so leave
    // running 28 Jul - 3 Aug across a fortnight boundary was dropped from BOTH
    // periods and never paid at all.
    //
    // `paid_in_payroll_id IS NULL` makes leave payment IDEMPOTENT (migration 008).
    // Without it, deleting a payroll and regenerating it paid the same leave a
    // second time — the deduction from the deleted run was never reversed and the
    // request still looked unpaid. The column is ON DELETE SET NULL, so genuinely
    // deleting a payroll releases its leave for repayment, which is correct.
    const leaveRequests = await readAll(() => supabase
        .from('LeaveRequest')
        .select('*, LeaveType(*)')
        .eq('business_id', businessId)
        .eq('status', 'approved')
        .is('paid_in_payroll_id', null)
        .lte('start_date', periodEnd)
        .gte('end_date', periodStart), 'approved leave');

    // 2. Group by Employee
    const employeeIds = new Set<string>([
        ...timesheets.map((ts: any) => ts.employee_id),
        ...leaveRequests.map((lr: any) => lr.employee_id),
    ].filter(Boolean));

    // 2.1 Rate history for everyone in one read, so leave can be priced.
    //
    // The engine used to read `Employee.weekday_rate`. That column lives on
    // EmployeeRateHistory, so the query errored, the error was never checked, and
    // `baseRate` fell back to 0 — every paid leave hour was worth NOTHING.
    const rateRows = employeeIds.size > 0
        ? await readAll(() => supabase
            .from('EmployeeRateHistory')
            .select('*')
            .eq('business_id', businessId)
            .in('employee_id', [...employeeIds]), 'employee pay rates')
        : [];

    const rateHistoryByEmployee = new Map<string, any[]>();
    for (const row of rateRows as any[]) {
        const list = rateHistoryByEmployee.get(row.employee_id) ?? [];
        list.push(row);
        rateHistoryByEmployee.set(row.employee_id, list);
    }

    // 2.2 Leave balances, read once.
    //
    // These were queried one at a time inside the per-employee loop, and again
    // inside the accrual loop — up to (employees x leave types) sequential round
    // trips. On a full roster that is hundreds of queries in series, and the
    // accrual ones run AFTER the payroll lines are committed, so a serverless
    // timeout there leaves a finished payroll with accrual half applied.
    //
    // Both the payment year (the year the leave falls in) and the accrual year
    // (the year of the period) are needed, and they differ for leave that runs
    // across New Year.
    const accrualYear = Number(periodEnd.slice(0, 4));
    const balanceYears = new Set<number>([accrualYear]);
    for (const lr of leaveRequests as any[]) {
        balanceYears.add(Number(String(lr.start_date).slice(0, 4)));
    }

    const balanceKey = (employeeId: string, leaveTypeId: string, year: number) =>
        `${employeeId}|${leaveTypeId}|${year}`;

    const balanceRows = employeeIds.size > 0
        ? await readAll(() => supabase
            .from('LeaveBalance')
            .select('*')
            .eq('business_id', businessId)
            .in('employee_id', [...employeeIds])
            .in('year', [...balanceYears]), 'leave balances')
        : [];

    const balanceIndex = new Map<string, any>();
    for (const row of balanceRows as any[]) {
        balanceIndex.set(balanceKey(row.employee_id, row.leave_type_id, row.year), row);
    }

    let totalGross = 0;
    let totalSuper = 0;

    // 2.3 The super rate that applies to this run. Read once; a line's
    // `super_amount` is fixed at generation, so a later change to the rate does
    // not rewrite history.
    const { super_rate: superRate } = await loadTimesheetSettings(supabase, businessId);

    // 3. Prepare Payroll Parent
    const payrollData: PayrollInsert = {
        payroll_id: crypto.randomUUID(),
        business_id: businessId,
        period_start: periodStart,
        period_end: periodEnd,
        total_gross: 0, // calculated below
        total_net: 0,   // placeholder — no PAYG or superannuation yet (Phase 9)
        status: 'draft',
        approved_by: null,
        approved_at: null,
    };

    const { data: payroll, error: payrollErr } = await supabase
        .from('Payroll')
        .insert(payrollData)
        .select()
        .single();

    if (payrollErr || !payroll) throw new Error(payrollErr?.message || 'Failed to create payroll');

    /**
     * Everything past this point has a committed header to clean up on failure.
     *
     * There is no transaction available through PostgREST, so this is a
     * compensating rollback: without it a failed line insert left a Payroll row
     * showing a dollar total with no employees in it, and the only trace was a
     * console.error.
     */
    const abort = async (message: string): Promise<never> => {
        const { error: cleanupError } = await supabase
            .from('Payroll')
            .delete()
            .eq('payroll_id', payroll.payroll_id);

        if (cleanupError) {
            console.error(
                `[generatePayroll] ORPHAN PAYROLL ${payroll.payroll_id} — could not roll back after "${message}": ${cleanupError.message}`
            );
        }

        throw new Error(message);
    };

    const payrollLines: PayrollLineInsert[] = [];
    /** Balance updates are applied only once the lines are safely inserted. */
    const leaveDeductions: Array<{ balance_id: string; taken_hours: number; pending_hours: number }> = [];
    /** Leave requests to stamp as paid, likewise only after the lines commit. */
    const leavePaidStamps: string[] = [];
    /** Timesheets to stamp as paid, so a later overlapping period cannot re-pay them. */
    const timesheetPaidStamps: string[] = [];

    // 4. Create Lines
    for (const employeeId of employeeIds) {
        const empTimesheets = timesheets.filter((ts: any) => ts.employee_id === employeeId);
        const empLeaveRequests = leaveRequests.filter((lr: any) => lr.employee_id === employeeId);

        let employeeGross = 0;
        const breakdown: any[] = [];

        // Add Timesheet Hours — already priced by the timesheet engine.
        for (const ts of empTimesheets as any[]) {
            // A non-numeric or null gross_pay used to propagate NaN straight into
            // the employee's line and the header total, where it reads as a
            // missing figure rather than a broken one.
            const tsGross = Number(ts.gross_pay);
            employeeGross += Number.isFinite(tsGross) ? tsGross : 0;
            breakdown.push({
                type: 'work',
                date: ts.date,
                hours: ts.actual_hours,
                rate: ts.hourly_rate,
                pay: ts.gross_pay
            });
            if (ts.timesheet_id) timesheetPaidStamps.push(ts.timesheet_id);
        }

        // Add Leave Hours (only if paid, and only up to the accrued balance)
        for (const lr of empLeaveRequests as any[]) {
            const isPaidType = lr.LeaveType?.is_paid ?? true;
            if (!isPaidType) continue;

            // The rate in force when the leave was taken, not whatever row came
            // back first.
            const { rate, missing: rateMissing } = resolveRateForDate(
                rateHistoryByEmployee.get(employeeId) ?? [],
                String(lr.start_date).slice(0, 10)
            );
            const baseRate = Number(rate?.weekday_rate ?? 0);

            // Calendar year of the leave itself. Parsed off the string rather than
            // through `new Date()`, which shifts the year for a 1 January date on a
            // host behind UTC.
            const leaveYear = Number(String(lr.start_date).slice(0, 4));

            const balance = balanceIndex.get(balanceKey(employeeId, lr.leave_type_id, leaveYear));

            const requested = Number(lr.total_hours) || 0;
            const remaining = Math.max(
                0,
                Number(balance?.accrued_hours || 0) - Number(balance?.taken_hours || 0)
            );

            // Pay what the employee actually has. This was
            //   if (remaining >= total_hours) { ...pay... }
            // so 30 hours requested against 25 accrued paid ZERO — no line, no
            // flag, no message. Paying the available balance and recording the
            // shortfall is strictly better than silently paying nothing.
            const paidHours = Math.min(requested, remaining);
            const unpaidHours = Number((requested - paidHours).toFixed(2));
            const leavePay = paidHours * baseRate;

            employeeGross += leavePay;

            breakdown.push({
                type: 'leave',
                // Which request this payment settles — the human-readable half of
                // the `paid_in_payroll_id` link written below.
                leave_request_id: lr.request_id,
                leave_type: lr.LeaveType?.name,
                date: lr.start_date, // Simplify to start_date for the breakdown
                hours: Number(paidHours.toFixed(2)),
                unpaid_hours: unpaidHours,
                rate: baseRate,
                // A $0 line reads as "no entitlement". When the cause is actually
                // "this employee has no pay rate on file" that is a different
                // problem with a different fix, and it must not look like the
                // first one.
                rate_missing: rateMissing || undefined,
                pay: Number(leavePay.toFixed(2))
            });

            // Deduct what was paid, so the same leave cannot be paid again next
            // period. The engine never did this — the comment said "in Part 7 we
            // update the taken_hours" and Part 7 accrues instead.
            //
            // PAYMENT IS THE ONLY PLACE `taken_hours` MOVES. The leave APPROVAL
            // route used to add the full requested hours here too, so the same
            // absence was subtracted twice — and because `remaining` above is
            // computed as accrued - taken, the request's own hours were already
            // missing from its own balance by the time payroll read it. A 38-hour
            // request against a 40-hour balance paid TWO hours. Approval now moves
            // `pending_hours` instead, which this step clears.
            if (balance?.balance_id) {
                // The whole request leaves `pending` — it has been settled by this
                // run, whether it was paid in full, in part, or not at all.
                const newPending = Math.max(0, Number(balance.pending_hours || 0) - requested);
                const newTaken = Number((Number(balance.taken_hours || 0) + paidHours).toFixed(2));

                if (paidHours > 0 || newPending !== Number(balance.pending_hours || 0)) {
                    leaveDeductions.push({
                        balance_id: balance.balance_id,
                        taken_hours: newTaken,
                        pending_hours: Number(newPending.toFixed(2)),
                    });
                }

                // KEEP THE INDEX TRUTHFUL. `balanceIndex` is read again by the
                // accrual step below, which spreads the row it finds. Leaving the
                // pre-deduction snapshot in place meant the accrual upsert wrote
                // the OLD `taken_hours` back over the deduction applied moments
                // earlier — silently restoring an entitlement that had just been
                // paid out, so the same leave could be paid again. Two writers to
                // one row, and the second one was working from a stale copy.
                balance.taken_hours = newTaken;
                balance.pending_hours = Number(newPending.toFixed(2));
            }

            // Stamp the request itself, so a re-run cannot pick it up again.
            // Every leave that reached a payroll line is stamped, including a
            // zero-hour one: it was considered and settled by THIS run, and
            // leaving it unstamped would offer it to the next one.
            leavePaidStamps.push(lr.request_id);
        }

        totalGross += employeeGross;

        // Employer super on the whole gross: every dollar here is ordinary-time
        // earnings (the engine's "overtime" is over-roster at ordinary rates,
        // not award overtime), and paid leave attracts super too. An on-cost
        // beside the wage, never subtracted from it.
        const superAmount = calculateSuper(Number(employeeGross.toFixed(2)), superRate);
        totalSuper += superAmount;

        payrollLines.push({
            payroll_id: payroll.payroll_id,
            employee_id: employeeId,
            gross_wages: Number(employeeGross.toFixed(2)),
            additions: 0,
            deductions: 0,
            // Equal to gross BY DESIGN. PAYG withholding is deliberately out of
            // scope for this module — tax is handled by whoever runs the actual
            // pay run — so there is nothing to subtract. Super is reported in
            // its own column and is not a deduction either.
            //
            // The column name is the pre-existing schema's, not a claim that tax
            // was applied. Anything DISPLAYING this figure must label it gross.
            net_pay: Number(employeeGross.toFixed(2)),
            super_amount: superAmount,
            hours_breakdown: breakdown,
            payment_status: 'pending',
            payment_date: null
        });
    }

    // 5. Bulk insert lines — FATAL. A failed insert used to be logged and ignored.
    if (payrollLines.length > 0) {
        const { error: linesErr } = await supabase
            .from('PayrollLine')
            .insert(payrollLines);

        if (linesErr) await abort(`Failed to write payroll lines: ${linesErr.message}`);
    }

    // 5.1 Apply the leave deductions now the lines are committed.
    for (const deduction of leaveDeductions) {
        const { error: deductError } = await supabase
            .from('LeaveBalance')
            .update({
                taken_hours: deduction.taken_hours,
                pending_hours: deduction.pending_hours,
                updated_at: new Date().toISOString(),
            })
            .eq('balance_id', deduction.balance_id);

        if (deductError) {
            // The pay is correct and committed; the balance is not. Loud, because
            // an un-deducted balance means this leave can be paid a second time.
            console.error(
                `[generatePayroll] Paid leave but FAILED to deduct balance ${deduction.balance_id}: ${deductError.message}`
            );
        }
    }

    // 5.2 Stamp the settled leave requests (migration 008). One statement for all
    //     of them; this is the guard that makes regeneration safe.
    if (leavePaidStamps.length > 0) {
        const { error: stampError } = await supabase
            .from('LeaveRequest')
            .update({ paid_in_payroll_id: payroll.payroll_id })
            .in('request_id', leavePaidStamps);

        if (stampError) {
            console.error(
                `[generatePayroll] Paid leave but FAILED to stamp requests [${leavePaidStamps.join(', ')}] against payroll ${payroll.payroll_id}: ${stampError.message} — these could be paid again on a re-run.`
            );
        }
    }

    // 5.3 Stamp the settled timesheets (migration 009). Same guard, same reason:
    //     without it an OVERLAPPING period re-reads and re-pays the same worked
    //     hours, because the duplicate check only catches an exact period match.
    if (timesheetPaidStamps.length > 0) {
        const { error: tsStampError } = await supabase
            .from('TimeSheet')
            .update({ paid_in_payroll_id: payroll.payroll_id })
            .in('timesheet_id', timesheetPaidStamps);

        if (tsStampError) {
            console.error(
                `[generatePayroll] Paid worked hours but FAILED to stamp ${timesheetPaidStamps.length} timesheet(s) against payroll ${payroll.payroll_id}: ${tsStampError.message} — these could be paid again by an overlapping period.`
            );
        }
    }

    // 6. Update total gross on parent
    const { error: totalError } = await supabase
        .from('Payroll')
        .update({
            total_gross: Number(totalGross.toFixed(2)),
            total_net: Number(totalGross.toFixed(2)),
            total_super: Number(totalSuper.toFixed(2)),
        })
        .eq('payroll_id', payroll.payroll_id);

    if (totalError) {
        console.error(`[generatePayroll] Lines written but header total not updated: ${totalError.message}`);
    }

    // 7. Accrue Leave for Employees
    const { data: leaveTypes, error: leaveTypeError } = await supabase
        .from('LeaveType')
        .select('*')
        .eq('business_id', businessId)
        .not('accrual_rate', 'is', null);

    if (leaveTypeError) {
        console.error(`[generatePayroll] Skipped leave accrual: ${leaveTypeError.message}`);
    } else if (leaveTypes && leaveTypes.length > 0) {
        // Balances were read from `balanceIndex` above — `accrualYear` is the YEAR
        // OF THE PERIOD, not of the moment the run happens. Generating December's
        // payroll in January accrued into the following year, where the next
        // balance lookup would never find it.
        //
        // Both the reads and the writes are batched. This loop previously issued
        // two queries per employee per leave type, in series, after the payroll
        // lines had already been committed.
        const accrualUpdates: any[] = [];
        const accrualInserts: any[] = [];

        for (const line of payrollLines) {
            // Only accrue based on 'work' hours, not 'leave' hours
            const workHours = (line.hours_breakdown as any[])
                .filter(b => b.type === 'work')
                .reduce((sum: number, h: any) => sum + Number(h.hours || 0), 0);

            for (const lt of leaveTypes as any[]) {
                const earned = workHours * (lt.accrual_rate || 0);
                if (earned <= 0) continue;

                const currentBalance = balanceIndex.get(
                    balanceKey(line.employee_id as string, lt.leave_type_id, accrualYear)
                );

                if (currentBalance) {
                    // Accrual is NOT idempotent by nature — deleting a payroll and
                    // regenerating it would accrue the same hours twice. The stamp
                    // makes re-running the same period a no-op.
                    const lastAccrual = currentBalance.last_accrual_at
                        ? String(currentBalance.last_accrual_at).slice(0, 10)
                        : null;

                    if (lastAccrual && lastAccrual >= periodEnd) continue;

                    // `currentBalance` is the live indexed row, and the leave
                    // deduction above wrote its result back into it. That matters:
                    // this is a FULL-ROW upsert, so spreading a stale snapshot
                    // reverted `taken_hours` to its pre-payment value and handed
                    // the entitlement straight back. Anything that mutates a
                    // balance during a run must update the index too.
                    accrualUpdates.push({
                        ...currentBalance,
                        accrued_hours: Number(currentBalance.accrued_hours) + earned,
                        last_accrual_at: periodEnd,
                        updated_at: new Date().toISOString()
                    });
                } else {
                    accrualInserts.push({
                        employee_id: line.employee_id,
                        leave_type_id: lt.leave_type_id,
                        business_id: businessId,
                        accrued_hours: earned,
                        taken_hours: 0,
                        pending_hours: 0,
                        year: accrualYear,
                        last_accrual_at: periodEnd
                    });
                }
            }
        }

        if (accrualInserts.length > 0) {
            // Upsert, not insert. `leavebalance_unique (employee_id,
            // leave_type_id, year)` means ONE pre-existing row — created by a
            // concurrent run, or by the leave-type route — failed the ENTIRE
            // batch, and the failure was only logged, so every employee silently
            // lost that period's accrual.
            const { error } = await supabase
                .from('LeaveBalance')
                .upsert(accrualInserts, { onConflict: 'employee_id,leave_type_id,year' });
            if (error) console.error(`[generatePayroll] Leave accrual insert failed: ${error.message}`);
        }

        if (accrualUpdates.length > 0) {
            // Upsert on the primary key, so all updates go in one round trip.
            const { error } = await supabase
                .from('LeaveBalance')
                .upsert(accrualUpdates, { onConflict: 'balance_id' });
            if (error) console.error(`[generatePayroll] Leave accrual update failed: ${error.message}`);
        }
    }

    return { ...payroll, total_gross: totalGross, lines_count: payrollLines.length };
}
