import { NextRequest } from 'next/server';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse, validateRequiredFields } from '@/lib/api-helpers';
import { createAdminClient } from '@/lib/supabase/admin';
import { getXeroClient } from '@/lib/xero';
import { Timesheet, TimesheetStatus } from 'xero-node/dist/gen/model/payroll-au/models';

/**
 * POST /api/xero/sync-payroll
 *
 * Push an approved payroll's worked hours into XERO PAYROLL as timesheets, so
 * Xero calculates PAYG and superannuation and lodges STP.
 *
 * This used to call `accountingApi.createInvoices`, raising each employee as an
 * accounts-payable BILL against a hardcoded account code `'477'` — which the
 * code itself noted was the Xero demo company's. That booked staff as suppliers,
 * produced no PAYG or super liability, and lodged nothing.
 *
 * WHAT THIS DOES NOT DO — deliberately.
 *   It does not create or post the pay run. Posting a pay run moves money and
 *   files an STP report with the ATO; that keeps a human review step inside Xero.
 *   The owner posts the pay run there once the timesheets have landed.
 *
 * Access: Owner. Requires `payroll.timesheets`.
 */

/** Inclusive whole-day difference. Both inputs are YYYY-MM-DD. */
function daysBetween(startDate: string, endDate: string): number {
    const start = Date.parse(`${startDate}T00:00:00Z`);
    const end = Date.parse(`${endDate}T00:00:00Z`);
    return Math.floor((end - start) / 86_400_000);
}

export async function POST(request: NextRequest) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json();
        const validationError = validateRequiredFields(body, ['payroll_id']);
        if (validationError) return errorResponse(validationError, 400);

        const { payroll_id } = body;
        const supabase = createAdminClient();

        // 1. The payroll header.
        const { data: payroll, error: pError } = await supabase
            .from('Payroll')
            .select('*')
            .eq('payroll_id', payroll_id)
            .eq('business_id', authUser.business_id)
            .single();

        if (pError || !payroll) return errorResponse('Payroll not found or unauthorized', 404);
        if (payroll.status !== 'approved') {
            return errorResponse('Only approved payroll can be synced to Xero', 400);
        }

        // 2. The earnings-rate mapping. Without it we cannot build a single line.
        const { data: mappingRows, error: mapError } = await supabase
            .from('XeroEarningsMapping')
            .select('rate_type, xero_earnings_rate_id')
            .eq('business_id', authUser.business_id);

        if (mapError) return errorResponse(mapError.message, 500);

        const earningsRateFor = new Map<string, string>();
        for (const row of mappingRows ?? []) {
            earningsRateFor.set(row.rate_type, row.xero_earnings_rate_id);
        }

        if (earningsRateFor.size === 0) {
            return errorResponse(
                'No Xero earnings rates have been mapped for this business. Configure them first via /api/xero/payroll-settings.',
                400
            );
        }

        // 3. The timesheets this payroll actually settled.
        //
        //    `paid_in_payroll_id` (migration 009) is the exact set — it is what
        //    generatePayroll stamped. Re-deriving from the date range would risk
        //    picking up rows a different run paid.
        const { data: timesheets, error: tsError } = await supabase
            .from('TimeSheet')
            .select('employee_id, date, rate_type, actual_hours')
            .eq('business_id', authUser.business_id)
            .eq('paid_in_payroll_id', payroll_id);

        if (tsError) return errorResponse(tsError.message, 500);
        if (!timesheets || timesheets.length === 0) {
            return errorResponse('This payroll has no timesheets stamped against it', 400);
        }

        // 4. Who has already been pushed for this payroll — the idempotency guard.
        const { data: alreadySynced } = await supabase
            .from('XeroTimesheetSync')
            .select('employee_id')
            .eq('payroll_id', payroll_id);

        const syncedEmployees = new Set((alreadySynced ?? []).map((r) => r.employee_id));

        // 5. Employees, for their Xero ids.
        const employeeIds = [...new Set(timesheets.map((t) => t.employee_id))];
        const { data: employees, error: eError } = await supabase
            .from('Employee')
            .select('employee_id, first_name, last_name, xero_employee_id')
            .in('employee_id', employeeIds);

        if (eError) return errorResponse(eError.message, 500);

        const employeeById = new Map((employees ?? []).map((e) => [e.employee_id, e]));

        const xero = await getXeroClient(authUser.business_id).catch(() => null);
        if (!xero) return errorResponse('Xero not connected', 400);

        const tenants = await xero.updateTenants();
        if (!tenants || tenants.length === 0) return errorResponse('No Xero tenant available', 400);
        const tenantId = tenants[0].tenantId;

        const periodStart = String(payroll.period_start);
        const periodEnd = String(payroll.period_end);
        const dayCount = daysBetween(periodStart, periodEnd) + 1;

        if (dayCount <= 0 || dayCount > 366) {
            return errorResponse(`Payroll period looks wrong: ${periodStart} to ${periodEnd}`, 400);
        }

        const results = {
            pushed: 0,
            already_synced: 0,
            skipped: [] as Array<{ employee_id: string; reason: string }>,
            failed: [] as Array<{ employee_id: string; error: string }>,
        };

        for (const employeeId of employeeIds) {
            if (syncedEmployees.has(employeeId)) {
                results.already_synced++;
                continue;
            }

            const employee = employeeById.get(employeeId);
            if (!employee?.xero_employee_id) {
                results.skipped.push({
                    employee_id: employeeId,
                    reason: 'not yet synced to Xero Payroll — run sync-employees first',
                });
                continue;
            }

            const rows = timesheets.filter((t) => t.employee_id === employeeId);

            // Xero wants one line per earnings rate, carrying a per-day array of
            // units indexed from the period start. Build the buckets first.
            const unitsByRateId = new Map<string, number[]>();
            const unmappedRateTypes = new Set<string>();

            const addUnits = (rateKey: string, dayIndex: number, hours: number) => {
                const rateId = earningsRateFor.get(rateKey);
                if (!rateId) {
                    unmappedRateTypes.add(rateKey);
                    return;
                }
                if (!unitsByRateId.has(rateId)) {
                    unitsByRateId.set(rateId, new Array(dayCount).fill(0));
                }
                unitsByRateId.get(rateId)![dayIndex] += hours;
            };

            let outOfRange = false;

            for (const row of rows) {
                const dayIndex = daysBetween(periodStart, String(row.date));
                if (dayIndex < 0 || dayIndex >= dayCount) {
                    // A timesheet stamped to this payroll but dated outside its
                    // period. Refuse rather than silently dropping the hours.
                    outOfRange = true;
                    break;
                }

                // `actual_hours` ONLY — deliberately.
                //
                // `overtime_hours` is `actual - rostered` (timesheet-engine.ts),
                // i.e. a SUBSET of actual_hours, not something on top of it. The
                // engine prices the whole lot at ordinary rates and calls the
                // figure "Over Rostered Hours" precisely because it is a variance
                // from the roster, not an award overtime entitlement.
                //
                // This used to push a second `overtime` line as well, which paid
                // those hours twice. On the live data that was 100.68 hours
                // already inside 169.68 — Xero would have been sent ~270 hours
                // for ~170 worked.
                const ordinary = Number(row.actual_hours ?? 0);

                if (Number.isFinite(ordinary) && ordinary > 0) {
                    addUnits(String(row.rate_type ?? 'weekday'), dayIndex, ordinary);
                }
            }

            if (outOfRange) {
                results.skipped.push({
                    employee_id: employeeId,
                    reason: 'has a timesheet dated outside the payroll period',
                });
                continue;
            }

            if (unmappedRateTypes.size > 0) {
                results.skipped.push({
                    employee_id: employeeId,
                    reason: `no Xero earnings rate mapped for: ${[...unmappedRateTypes].join(', ')}`,
                });
                continue;
            }

            if (unitsByRateId.size === 0) {
                results.skipped.push({ employee_id: employeeId, reason: 'no payable hours' });
                continue;
            }

            const timesheet: Timesheet = {
                employeeID: employee.xero_employee_id,
                startDate: periodStart,
                endDate: periodEnd,
                // Our timesheets are already manager-approved locally, so they go
                // in ready for the pay run rather than as drafts.
                status: TimesheetStatus.APPROVED,
                timesheetLines: [...unitsByRateId.entries()].map(([earningsRateID, numberOfUnits]) => ({
                    earningsRateID,
                    numberOfUnits,
                })),
            };

            try {
                const res = await xero.payrollAUApi.createTimesheet(tenantId, [timesheet]);
                const created = res.body.timesheets?.[0];

                if (!created?.timesheetID) {
                    results.failed.push({
                        employee_id: employeeId,
                        error: 'Xero accepted the timesheet but returned no timesheetID',
                    });
                    continue;
                }

                const totalHours = [...unitsByRateId.values()]
                    .flat()
                    .reduce((sum, h) => sum + h, 0);

                const { error: recordError } = await supabase
                    .from('XeroTimesheetSync')
                    .insert({
                        business_id: authUser.business_id,
                        payroll_id,
                        employee_id: employeeId,
                        xero_timesheet_id: created.timesheetID,
                        hours: Number(totalHours.toFixed(2)),
                    });

                if (recordError) {
                    // The timesheet exists in Xero but we failed to record it.
                    // Say so loudly: without this row a re-run pushes it again and
                    // the employee is paid twice.
                    console.error(
                        `[sync-payroll] Created Xero timesheet ${created.timesheetID} for ${employeeId} but FAILED to record it: ${recordError.message}. A re-run WILL duplicate it.`
                    );
                    results.failed.push({
                        employee_id: employeeId,
                        error: `Pushed to Xero but not recorded locally: ${recordError.message}. Do not re-run until this is reconciled.`,
                    });
                    continue;
                }

                results.pushed++;
            } catch (err: any) {
                const detail =
                    err?.response?.body?.Elements?.[0]?.ValidationErrors?.map((v: any) => v.Message).join('; ') ||
                    err?.response?.body?.Message ||
                    err.message;
                console.error(`[sync-payroll] Failed for ${employeeId}:`, detail);
                results.failed.push({ employee_id: employeeId, error: detail });
            }
        }

        // Track the run itself, as the old implementation did.
        await supabase.from('XeroSync').insert({
            business_id: authUser.business_id,
            payroll_id,
            status: results.failed.length > 0 ? 'failed' : 'sync',
            synced_at: new Date().toISOString(),
            error_message: results.failed.length > 0
                ? results.failed.map((f) => `${f.employee_id}: ${f.error}`).join(' | ')
                : null,
        });

        const summary =
            `${results.pushed} pushed, ${results.already_synced} already synced, ` +
            `${results.skipped.length} skipped, ${results.failed.length} failed`;

        return successResponse(
            results,
            `Timesheets sent to Xero Payroll: ${summary}. Post the pay run in Xero to calculate PAYG and super.`
        );
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}
