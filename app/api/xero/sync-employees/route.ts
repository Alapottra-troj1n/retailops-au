import { NextRequest } from 'next/server';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { createAdminClient } from '@/lib/supabase/admin';
import { getXeroClient } from '@/lib/xero';
// The package root re-exports only the ACCOUNTING models (see xero-node's
// dist/index.d.ts), and its `Employee` is the accounting one. Payroll AU models
// have to be imported from their own path. There is no `exports` map in the
// package, so this deep import is supported.
import {
    Employee as XeroPayrollEmployee,
    EarningsRateCalculationType,
    EmploymentBasis,
    ResidencyStatus,
    State as XeroState,
} from 'xero-node/dist/gen/model/payroll-au/models';
import { resolveRateForDate } from '@/lib/rate-history';

/**
 * POST /api/xero/sync-employees
 *
 * Push employees into XERO PAYROLL, so Xero can own PAYG withholding,
 * superannuation and STP lodgement. This app keeps rostering, timesheets, award
 * interpretation and leave accrual.
 *
 * This previously called `accountingApi.createContacts`, which created each
 * employee as an accounting CONTACT. That is not a payroll record: it produced
 * no tax declaration, no super membership, and nothing lodgeable. It also
 * created a duplicate contact on every run, because nothing was ever stored to
 * match against.
 *
 * Also pushes each employee's PAY RATE into their Xero pay template. This app
 * owns what people are paid; Xero is only being asked to calculate PAYG and
 * super. Without this the two hold separate rates and drift apart silently.
 *
 * Access: Owner
 *
 * Requires the `payroll.employees` and `payroll.settings` scopes. Businesses
 * that connected Xero before those scopes were added will get 403s here until
 * they reconnect — see the note in lib/xero.ts.
 *
 * KNOWN GAP — the evening rate has no representation here.
 *   `EmployeeRateHistory.evening_rate` is applied by `priceIntervals` locally,
 *   but `TimeSheet.rate_type` only has weekday/saturday/sunday/public Holiday,
 *   so evening hours travel to Xero under the day's ordinary rate and lose the
 *   premium. Harmless while no employee has an evening rate set; it would
 *   UNDERPAY anyone who does. Closing it needs a rate-type change, not a
 *   mapping entry.
 */

/** Our residency enum -> Xero's. 1:1. */
const RESIDENCY_MAP: Record<string, ResidencyStatus> = {
    resident: ResidencyStatus.AUSTRALIANRESIDENT,
    foreign_resident: ResidencyStatus.FOREIGNRESIDENT,
    working_holiday_maker: ResidencyStatus.WORKINGHOLIDAYMAKER,
};

/**
 * Our employment_basis enum -> Xero's. NOT 1:1, deliberately.
 *
 * Migration 010 modelled the STP Phase 2 code set, which is the correct thing to
 * store. Xero's Payroll AU `EmploymentBasis` predates it and has no equivalent
 * for `voluntary_agreement` or `death_beneficiary`, and adds SUPERINCOMESTREAM
 * which we do not model. Unmappable values are reported rather than silently
 * coerced — sending the wrong basis produces wrong STP data.
 */
const EMPLOYMENT_BASIS_MAP: Record<string, EmploymentBasis> = {
    full_time: EmploymentBasis.FULLTIME,
    part_time: EmploymentBasis.PARTTIME,
    casual: EmploymentBasis.CASUAL,
    labour_hire: EmploymentBasis.LABOURHIRE,
    non_employee: EmploymentBasis.NONEMPLOYEE,
};

const VALID_STATES = new Set(['ACT', 'NSW', 'NT', 'QLD', 'SA', 'TAS', 'VIC', 'WA']);

/**
 * Everything Xero requires that this app may not have collected yet.
 * Returns the reasons an employee cannot be synced, or [] if they are ready.
 */
function readinessProblems(emp: any): string[] {
    const problems: string[] = [];

    if (!emp.first_name || !emp.last_name) problems.push('name incomplete');
    // XeroPayrollEmployee.dateOfBirth is required.
    if (!emp.dob) problems.push('date of birth missing');
    // PayrollAu.HomeAddress.addressLine1 is required.
    if (!emp.address_line_1) problems.push('home address missing');
    if (emp.state_region && !VALID_STATES.has(String(emp.state_region).toUpperCase())) {
        problems.push(`state "${emp.state_region}" is not an Australian state code`);
    }
    if (emp.tax_free_threshold_claimed === null || emp.tax_free_threshold_claimed === undefined) {
        problems.push('tax declaration not completed');
    }
    if (!emp.residency) problems.push('residency status missing');
    if (emp.employment_basis && !EMPLOYMENT_BASIS_MAP[emp.employment_basis]) {
        problems.push(`employment basis "${emp.employment_basis}" has no Xero equivalent`);
    }

    return problems;
}

export async function POST(request: NextRequest) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const xero = await getXeroClient(authUser.business_id).catch(() => null);
        if (!xero) return errorResponse('Xero not connected', 400);

        const supabase = createAdminClient();

        const { data: employees, error } = await supabase
            .from('Employee')
            .select('*')
            .eq('business_id', authUser.business_id)
            .eq('status', 'active');

        if (error) return errorResponse(error.message);
        if (!employees || employees.length === 0) {
            return successResponse({ created: 0, updated: 0, skipped: [], failed: [] }, 'No active employees to sync');
        }

        // The ordinary earnings rate this business mapped. It is what the pay
        // template's rate is attached to, so without it there is nowhere to put
        // the rate and Xero would fall back to whatever its own employee record
        // says — which is exactly the divergence this sync exists to prevent.
        const { data: weekdayMapping, error: mapError } = await supabase
            .from('XeroEarningsMapping')
            .select('xero_earnings_rate_id')
            .eq('business_id', authUser.business_id)
            .eq('rate_type', 'weekday')
            .maybeSingle();

        if (mapError) return errorResponse(mapError.message, 500);
        if (!weekdayMapping?.xero_earnings_rate_id) {
            return errorResponse(
                'No Xero earnings rate is mapped for weekday hours. Map it under Settings → Xero Payroll first, ' +
                'otherwise pay rates cannot be pushed and Xero would pay its own rate instead of yours.',
                400
            );
        }
        const ordinaryEarningsRateId = weekdayMapping.xero_earnings_rate_id;

        // Pay rates, read once and indexed. `resolveRateForDate` picks the row
        // that applies today, the same helper the timesheet engine uses — so the
        // rate pushed to Xero is the one this app would price with.
        const { data: rateRows, error: rateError } = await supabase
            .from('EmployeeRateHistory')
            .select('*')
            .eq('business_id', authUser.business_id);

        if (rateError) return errorResponse(rateError.message, 500);

        const rateHistoryByEmployee = new Map<string, any[]>();
        for (const row of rateRows ?? []) {
            const list = rateHistoryByEmployee.get(row.employee_id) ?? [];
            list.push(row);
            rateHistoryByEmployee.set(row.employee_id, list);
        }

        const today = new Date().toISOString().slice(0, 10);

        const tenants = await xero.updateTenants();
        if (!tenants || tenants.length === 0) return errorResponse('No Xero tenant available', 400);
        const tenantId = tenants[0].tenantId;

        // Resolve super funds once per run, not once per employee. Matched on USI
        // because that is what an employee supplies; Xero keys on its own GUID.
        const usiToFundId = new Map<string, string>();
        try {
            const funds = await xero.payrollAUApi.getSuperfunds(tenantId);
            for (const fund of funds.body.superFunds ?? []) {
                if (fund.uSI && fund.superFundID) {
                    usiToFundId.set(fund.uSI.toUpperCase(), fund.superFundID);
                }
            }
        } catch (err: any) {
            // Non-fatal: employees can be created without a super membership and
            // have it attached later. Failing the whole sync here would be worse.
            console.error('[sync-employees] Could not read Xero super funds:', err.message);
        }

        const results = {
            created: 0,
            updated: 0,
            skipped: [] as Array<{ employee_id: string; reasons: string[] }>,
            failed: [] as Array<{ employee_id: string; error: string }>,
        };

        for (const emp of employees) {
            const problems = readinessProblems(emp);

            // A pay rate is not optional here. Pushing an employee with no rate
            // leaves Xero using its own figure — most likely zero — and the pay
            // run would look successful while paying nothing.
            const resolvedRate = resolveRateForDate(rateHistoryByEmployee.get(emp.employee_id), today);
            const weekdayRate = Number(resolvedRate.rate?.weekday_rate ?? 0);

            if (resolvedRate.missing || !Number.isFinite(weekdayRate) || weekdayRate <= 0) {
                problems.push('no pay rate set — add one under Pay Scale History');
            }

            if (problems.length > 0) {
                results.skipped.push({ employee_id: emp.employee_id, reasons: problems });
                continue;
            }

            try {
                const payload: XeroPayrollEmployee = {
                    firstName: emp.first_name,
                    lastName: emp.last_name,
                    dateOfBirth: String(emp.dob),
                    email: emp.email ?? undefined,
                    mobile: emp.phone ?? undefined,
                    startDate: emp.start_date ? String(emp.start_date) : undefined,
                    jobTitle: emp.role_title ?? undefined,
                    homeAddress: {
                        addressLine1: emp.address_line_1,
                        addressLine2: emp.address_line_2 ?? undefined,
                        city: emp.suburb ?? undefined,
                        region: emp.state_region
                            ? (String(emp.state_region).toUpperCase() as unknown as XeroState)
                            : undefined,
                        postalCode: emp.postcode ?? undefined,
                        country: emp.country ?? 'Australia',
                    },
                    taxDeclaration: {
                        taxFileNumber: emp.tfn ?? undefined,
                        aBN: emp.abn ?? undefined,
                        taxFreeThresholdClaimed: emp.tax_free_threshold_claimed ?? undefined,
                        residencyStatus: RESIDENCY_MAP[emp.residency],
                        australianResidentForTaxPurposes: emp.residency === 'resident',
                        employmentBasis: emp.employment_basis
                            ? EMPLOYMENT_BASIS_MAP[emp.employment_basis]
                            : undefined,
                        // Our single has_stsl_debt covers the consolidated
                        // Study and Training Support Loan. Xero still exposes the
                        // older split fields; hasLoanOrStudentDebt is the current one.
                        hasLoanOrStudentDebt: emp.has_stsl_debt ?? undefined,
                    },

                    // ── Pay rate ────────────────────────────────────────────
                    // This app is the source of truth for what someone is paid.
                    // Xero is only being asked to calculate PAYG and super, so
                    // its copy of the rate must come from here or the two will
                    // disagree — this app's payroll screen showing one gross and
                    // Xero's payslip another.
                    //
                    // Only the BASE rate is pushed. Penalty rates stay as Xero
                    // earnings-rate multipliers (Saturday 1.25x etc.), applied on
                    // top of this figure, which reproduces exactly what
                    // `priceIntervals` computes locally.
                    ordinaryEarningsRateID: ordinaryEarningsRateId,
                    payTemplate: {
                        earningsLines: [
                            {
                                earningsRateID: ordinaryEarningsRateId,
                                // ENTEREARNINGSRATE, not USEEARNINGSRATE: the
                                // latter tells Xero to use the rate configured on
                                // the earnings item, which is the behaviour being
                                // replaced.
                                calculationType: EarningsRateCalculationType.ENTEREARNINGSRATE,
                                ratePerUnit: weekdayRate,
                                // Zero standard hours ON PURPOSE. Hours come from
                                // the timesheets pushed by sync-payroll. Leaving a
                                // standing weekly figure here risks Xero paying it
                                // IN ADDITION to the timesheet, i.e. paying twice.
                                // Under-paying would be caught; over-paying leaves
                                // the business chasing money back.
                                numberOfUnitsPerWeek: 0,
                            },
                        ],
                    },
                };

                // Attach super membership only when the fund actually resolves.
                const fundId =
                    emp.xero_super_fund_id ||
                    (emp.super_usi ? usiToFundId.get(String(emp.super_usi).toUpperCase()) : undefined);

                if (fundId && emp.super_member_number) {
                    payload.superMemberships = [
                        { superFundID: fundId, employeeNumber: String(emp.super_member_number) },
                    ];
                }

                let xeroEmployeeId: string | undefined;

                if (emp.xero_employee_id) {
                    const res = await xero.payrollAUApi.updateEmployee(
                        tenantId,
                        emp.xero_employee_id,
                        [payload]
                    );
                    xeroEmployeeId = res.body.employees?.[0]?.employeeID ?? emp.xero_employee_id;
                    results.updated++;
                } else {
                    const res = await xero.payrollAUApi.createEmployee(tenantId, [payload]);
                    xeroEmployeeId = res.body.employees?.[0]?.employeeID;
                    results.created++;
                }

                // Persist the mapping, otherwise the next run creates a duplicate.
                const patch: Record<string, unknown> = {};
                if (xeroEmployeeId && xeroEmployeeId !== emp.xero_employee_id) {
                    patch.xero_employee_id = xeroEmployeeId;
                }
                if (fundId && fundId !== emp.xero_super_fund_id) {
                    patch.xero_super_fund_id = fundId;
                }

                if (Object.keys(patch).length > 0) {
                    const { error: patchError } = await supabase
                        .from('Employee')
                        .update(patch)
                        .eq('employee_id', emp.employee_id);

                    if (patchError) {
                        // The Xero record exists but we failed to record its id.
                        // Say so loudly — the next run would otherwise duplicate it.
                        console.error(
                            `[sync-employees] Synced ${emp.employee_id} to Xero as ${xeroEmployeeId} but FAILED to store the mapping: ${patchError.message}. The next sync will create a duplicate.`
                        );
                        results.failed.push({
                            employee_id: emp.employee_id,
                            error: `Synced to Xero but the local mapping did not save: ${patchError.message}`,
                        });
                    }
                }
            } catch (err: any) {
                const detail =
                    err?.response?.body?.Elements?.[0]?.ValidationErrors?.map((v: any) => v.Message).join('; ') ||
                    err?.response?.body?.Message ||
                    err.message;
                console.error(`[sync-employees] Failed for ${emp.employee_id}:`, detail);
                results.failed.push({ employee_id: emp.employee_id, error: detail });
            }
        }

        const summary =
            `${results.created} created, ${results.updated} updated, ` +
            `${results.skipped.length} skipped (incomplete), ${results.failed.length} failed`;

        return successResponse(results, `Payroll employee sync complete: ${summary}`);
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}
