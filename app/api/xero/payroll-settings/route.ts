import { NextRequest } from 'next/server';
import { requireRole } from '@/lib/auth';
import { successResponse, errorResponse } from '@/lib/api-helpers';
import { createAdminClient } from '@/lib/supabase/admin';
import { getXeroClient, MAPPABLE_RATE_TYPES } from '@/lib/xero';
import { requiredXeroRates, findMatchingXeroRate } from '@/lib/xero-setup';

/**
 * Xero payroll configuration — the earnings-rate mapping.
 *
 * A Xero timesheet line needs an `earningsRateID`, which is a GUID owned by one
 * tenant and named by whoever configured it. It cannot be derived from our
 * `rate_type`, so the owner states the correspondence once and it is stored in
 * XeroEarningsMapping.
 *
 * GET  — the rates and calendars that exist in the connected tenant, plus the
 *        mapping saved so far, so the UI can present a picker.
 * PUT  — save the mapping.
 *
 * Access: Owner. Requires the `payroll.settings` scope.
 */

export async function GET(request: NextRequest) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const supabase = createAdminClient();

        const { data: mapping, error: mappingError } = await supabase
            .from('XeroEarningsMapping')
            .select('rate_type, xero_earnings_rate_id')
            .eq('business_id', authUser.business_id);

        if (mappingError) return errorResponse(mappingError.message, 500);

        // What this business must create in Xero, read from ITS OWN rate history
        // rather than assumed. A guide that says "Saturday 1.25" to a business on
        // 1.3 is worse than no guide: the multiplier mismatch does not error, it
        // just pays the wrong amount.
        const { data: rateRows } = await supabase
            .from('EmployeeRateHistory')
            .select('saturday_multiplier, sunday_multiplier, public_holiday_multiplier')
            .eq('business_id', authUser.business_id);

        const required = requiredXeroRates(rateRows ?? []);

        // Employee readiness, so the checklist reports progress instead of just
        // listing steps. Mirrors readinessProblems() in sync-employees — kept as
        // counts here; the sync itself remains the authority on the detail.
        const { data: employees } = await supabase
            .from('Employee')
            .select('employee_id, dob, address_line_1, tax_free_threshold_claimed, residency, xero_employee_id')
            .eq('business_id', authUser.business_id)
            .eq('status', 'active');

        const activeEmployees = employees ?? [];
        const employeeReadiness = {
            active: activeEmployees.length,
            complete: activeEmployees.filter(
                (e) =>
                    e.dob &&
                    e.address_line_1 &&
                    e.tax_free_threshold_claimed !== null &&
                    e.tax_free_threshold_claimed !== undefined &&
                    e.residency
            ).length,
            synced_to_xero: activeEmployees.filter((e) => e.xero_employee_id).length,
        };

        const xero = await getXeroClient(authUser.business_id).catch(() => null);
        if (!xero) {
            // Still return the saved mapping — the UI can show what was chosen
            // previously even while the connection is down.
            return successResponse(
                {
                    connected: false,
                    payroll_enabled: false,
                    earnings_rates: [],
                    payroll_calendars: [],
                    mapping: mapping ?? [],
                    mappable_rate_types: MAPPABLE_RATE_TYPES,
                    // `matched_rate_id` is null everywhere: with no connection we
                    // cannot know what exists in Xero, and claiming "not found"
                    // would be a guess dressed as a fact.
                    required_rates: required.map((r) => ({ ...r, matched_rate_id: null })),
                    employee_readiness: employeeReadiness,
                },
                'Xero not connected'
            );
        }

        const tenants = await xero.updateTenants();
        if (!tenants || tenants.length === 0) return errorResponse('No Xero tenant available', 400);
        const tenantId = tenants[0].tenantId;

        // getPayItems returns every pay item; only earnings rates are relevant to
        // a timesheet line.
        //
        // A 403 here is not a fault: it means the connected organisation does not
        // have Xero Payroll. That surfaced as a bare 500 with no explanation,
        // which is indistinguishable from the integration being broken. It is a
        // configuration state, so it is reported as one.
        let payItems, calendars;
        try {
            [payItems, calendars] = await Promise.all([
                xero.payrollAUApi.getPayItems(tenantId),
                xero.payrollAUApi.getPayrollCalendars(tenantId),
            ]);
        } catch (apiErr: any) {
            const status = apiErr?.response?.statusCode ?? apiErr?.response?.status;
            const body = String(apiErr?.response?.body ?? '');

            if (status === 403 || /payroll has not been purchased/i.test(body)) {
                return successResponse(
                    {
                        connected: true,
                        payroll_enabled: false,
                        earnings_rates: [],
                        payroll_calendars: [],
                        mapping: mapping ?? [],
                        mappable_rate_types: MAPPABLE_RATE_TYPES,
                        required_rates: required.map((r) => ({ ...r, matched_rate_id: null })),
                        employee_readiness: employeeReadiness,
                    },
                    'The connected Xero organisation does not have Payroll enabled.'
                );
            }
            throw apiErr;
        }

        const earningsRates = (payItems.body.payItems?.earningsRates ?? []).map((rate) => ({
            earnings_rate_id: rate.earningsRateID,
            name: rate.name,
            type_of_units: rate.typeOfUnits,
            earnings_type: rate.earningsType,
            rate_type: rate.rateType,
            multiplier: rate.multiplier,
        }));

        const payrollCalendars = (calendars.body.payrollCalendars ?? []).map((cal) => ({
            payroll_calendar_id: cal.payrollCalendarID,
            name: cal.name,
            calendar_type: cal.calendarType,
        }));

        // Which requirements the tenant already satisfies. Matched on multiplier
        // rather than name — names are free text and a name match against the
        // wrong multiplier is the one error that pays people incorrectly without
        // failing.
        const requiredWithMatches = required.map((r) => ({
            ...r,
            matched_rate_id: findMatchingXeroRate(r, earningsRates as any)?.earnings_rate_id ?? null,
        }));

        return successResponse(
            {
                connected: true,
                payroll_enabled: true,
                earnings_rates: earningsRates,
                payroll_calendars: payrollCalendars,
                mapping: mapping ?? [],
                mappable_rate_types: MAPPABLE_RATE_TYPES,
                required_rates: requiredWithMatches,
                employee_readiness: employeeReadiness,
            },
            `Found ${earningsRates.length} earnings rate(s) and ${payrollCalendars.length} calendar(s)`
        );
    } catch (err: any) {
        const detail = err?.response?.body?.Message || err.message;
        return errorResponse(detail, 500);
    }
}

/**
 * PUT /api/xero/payroll-settings
 *
 * Body: { mapping: [{ rate_type, xero_earnings_rate_id }, ...] }
 *
 * Replaces the mapping for the listed rate types. Omitted rate types are left
 * alone rather than deleted, so a partial save cannot silently unmap something.
 */
export async function PUT(request: NextRequest) {
    try {
        const authUser = await requireRole('owner');
        if (!authUser) return errorResponse('Unauthorized', 401);

        const body = await request.json().catch(() => ({}));
        const entries = Array.isArray(body.mapping) ? body.mapping : null;

        if (!entries) return errorResponse('Body must contain a "mapping" array', 400);

        const rows = [];
        for (const entry of entries) {
            const rateType = entry?.rate_type;
            const rateId = entry?.xero_earnings_rate_id;

            if (!MAPPABLE_RATE_TYPES.includes(rateType)) {
                return errorResponse(
                    `Unknown rate_type "${rateType}". Expected one of: ${MAPPABLE_RATE_TYPES.join(', ')}`,
                    400
                );
            }
            if (typeof rateId !== 'string' || rateId.trim() === '') {
                return errorResponse(`Missing xero_earnings_rate_id for "${rateType}"`, 400);
            }

            rows.push({
                business_id: authUser.business_id,
                rate_type: rateType,
                xero_earnings_rate_id: rateId.trim(),
                updated_at: new Date().toISOString(),
            });
        }

        if (rows.length === 0) return errorResponse('No mapping entries supplied', 400);

        const supabase = createAdminClient();
        const { error } = await supabase
            .from('XeroEarningsMapping')
            .upsert(rows, { onConflict: 'business_id,rate_type' });

        if (error) return errorResponse(error.message, 500);

        return successResponse({ saved: rows.length }, `Saved ${rows.length} earnings rate mapping(s)`);
    } catch (err: any) {
        return errorResponse(err.message, 500);
    }
}
