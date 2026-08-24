"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { apiGet, apiPut } from "@/lib/api-client";
import { toast } from "sonner";
import { ArrowLeft, Link2, AlertTriangle, CheckCircle2 } from "lucide-react";
import {
    XeroSetupGuide,
    XeroRatesToCreate,
    XeroNextStep,
    type RequiredRateView,
    type EmployeeReadiness,
} from "@/components/payroll/xero-setup-guide";

/**
 * Map our rate types to the earnings rates that exist in the connected Xero
 * tenant.
 *
 * A Xero timesheet line carries an `earningsRateID` — a GUID owned by one tenant
 * and named by whoever configured it ("Ordinary Hours", "Saturday", …). It
 * cannot be derived from our `rate_type`, so the owner states the
 * correspondence once. Until every rate type in use is mapped,
 * `/api/xero/sync-payroll` skips the affected employees rather than guessing.
 */

/** Presentation labels. The keys are the values stored in TimeSheet.rate_type. */
const RATE_TYPE_LABELS: Record<string, string> = {
    weekday: "Weekday",
    saturday: "Saturday",
    sunday: "Sunday",
    "public Holiday": "Public Holiday",
};

interface EarningsRate {
    earnings_rate_id: string;
    name: string;
    type_of_units?: string;
}

interface SettingsPayload {
    connected: boolean;
    /** False when the connected organisation has no Xero Payroll subscription. */
    payroll_enabled: boolean;
    earnings_rates: EarningsRate[];
    payroll_calendars: Array<{ payroll_calendar_id: string; name: string; calendar_type?: string }>;
    mapping: Array<{ rate_type: string; xero_earnings_rate_id: string }>;
    mappable_rate_types: string[];
    /** What this business must create in Xero, derived from its own pay scales. */
    required_rates: RequiredRateView[];
    employee_readiness: EmployeeReadiness;
}

export default function XeroPayrollSettingsPage() {
    const queryClient = useQueryClient();

    const { data, isLoading } = useQuery<SettingsPayload>({
        queryKey: ["xero-payroll-settings"],
        queryFn: () => apiGet<SettingsPayload>("/xero/payroll-settings"),
    });

    // What is stored, derived straight from the query rather than copied into
    // state by an effect. Copying would need a re-render to settle and would go
    // stale the moment the query refetched.
    const savedMapping = React.useMemo(() => {
        const saved: Record<string, string> = {};
        for (const row of data?.mapping ?? []) {
            saved[row.rate_type] = row.xero_earnings_rate_id;
        }
        return saved;
    }, [data]);

    // Rates in the tenant that already satisfy a requirement, matched on
    // MULTIPLIER rather than name. Offered as a pre-fill only — it is never
    // treated as saved, because a suggestion the owner never confirmed is
    // exactly the kind of thing that should not be silently paying people.
    const suggested = React.useMemo(() => {
        const out: Record<string, string> = {};
        for (const r of data?.required_rates ?? []) {
            if (r.matched_rate_id) out[r.rate_type] = r.matched_rate_id;
        }
        return out;
    }, [data]);

    // Only what the user has actually touched this session is state.
    const [overrides, setOverrides] = useState<Record<string, string>>({});
    const selection = { ...suggested, ...savedMapping, ...overrides };

    const saveMutation = useMutation({
        mutationFn: (mapping: Array<{ rate_type: string; xero_earnings_rate_id: string }>) =>
            apiPut("/xero/payroll-settings", { mapping }),
        onSuccess: () => {
            toast.success("Earnings rate mapping saved");
            queryClient.invalidateQueries({ queryKey: ["xero-payroll-settings"] });
            setOverrides({});
        },
        onError: (err: Error) => toast.error(err.message || "Could not save the mapping"),
    });

    const handleSave = () => {
        const mapping = Object.entries(selection)
            .filter(([, rateId]) => rateId)
            .map(([rate_type, xero_earnings_rate_id]) => ({ rate_type, xero_earnings_rate_id }));

        if (mapping.length === 0) {
            toast.error("Choose at least one earnings rate before saving");
            return;
        }
        saveMutation.mutate(mapping);
    };

    const rateTypes = data?.mappable_rate_types ?? Object.keys(RATE_TYPE_LABELS);

    // "Unmapped" means NOT SAVED. Counting a pre-filled suggestion as mapped
    // would tell the owner they are finished while the database still holds
    // nothing, and the sync would keep skipping people with no clue why.
    const unmapped = rateTypes.filter((rt) => !savedMapping[rt]);

    /** Pre-filled but not yet persisted — needs one click to become real. */
    const unsavedSuggestions = rateTypes.filter(
        (rt) => !savedMapping[rt] && selection[rt]
    );

    return (
        <DashboardLayout role="owner" pageTitle="Xero Payroll Settings">
            <div className="mb-6">
                <Link
                    href="/owner/settings"
                    className="text-sm text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] inline-flex items-center gap-2"
                >
                    <ArrowLeft size={14} /> Back to settings
                </Link>
                <h1 className="text-2xl font-bold mt-2">Xero Payroll — Earnings Rates</h1>
                <p className="text-sm text-[hsl(var(--muted-foreground))] mt-1">
                    Tell us which Xero earnings rate each of your pay types corresponds to. Xero
                    uses this to work out PAYG and superannuation.
                </p>
            </div>

            {isLoading ? (
                <Card>
                    <CardContent className="py-10 text-center text-[hsl(var(--muted-foreground))]">
                        Loading your Xero settings…
                    </CardContent>
                </Card>
            ) : !data?.connected ? (
                <Card>
                    <CardContent className="py-10 text-center space-y-4">
                        <AlertTriangle className="mx-auto h-8 w-8 text-[hsl(var(--warning,45_93%_47%))]" />
                        <div>
                            <p className="font-medium">Xero is not connected</p>
                            <p className="text-sm text-[hsl(var(--muted-foreground))] mt-1">
                                Connect Xero first — this page reads the earnings rates from your
                                Xero account.
                            </p>
                        </div>
                        <Button asChild>
                            <Link href="/owner/settings">
                                <Link2 size={16} className="mr-2" /> Go to settings
                            </Link>
                        </Button>
                    </CardContent>
                </Card>
            ) : !data.payroll_enabled ? (
                <Card>
                    <CardContent className="py-10 text-center space-y-3">
                        <AlertTriangle className="mx-auto h-8 w-8 text-[hsl(var(--warning,45_93%_47%))]" />
                        <p className="font-medium">This Xero organisation doesn&apos;t have Payroll</p>
                        <p className="text-sm text-[hsl(var(--muted-foreground))] max-w-md mx-auto">
                            Xero returned &ldquo;Payroll has not been purchased&rdquo;. The connection and
                            permissions are fine — the organisation itself has no Payroll
                            subscription, so there are no earnings rates to map.
                        </p>
                        <p className="text-sm text-[hsl(var(--muted-foreground))] max-w-md mx-auto">
                            Reconnect and choose an organisation that has Payroll enabled — Xero&apos;s
                            Demo Company is the usual choice for testing.
                        </p>
                        <Button asChild variant="outline">
                            <Link href="/owner/settings">Back to settings</Link>
                        </Button>
                    </CardContent>
                </Card>
            ) : data.earnings_rates.length === 0 ? (
                <Card>
                    <CardContent className="py-10 text-center space-y-3">
                        <AlertTriangle className="mx-auto h-8 w-8 text-[hsl(var(--warning,45_93%_47%))]" />
                        <p className="font-medium">No earnings rates found in Xero</p>
                        <p className="text-sm text-[hsl(var(--muted-foreground))]">
                            Set up your pay items in Xero Payroll first, then come back here.
                        </p>
                    </CardContent>
                </Card>
            ) : (
                <>
                    <XeroSetupGuide
                        connected={data.connected}
                        payrollEnabled={data.payroll_enabled}
                        requiredRates={data.required_rates ?? []}
                        mappedRateTypes={Object.keys(savedMapping)}
                        readiness={data.employee_readiness ?? { active: 0, complete: 0, synced_to_xero: 0 }}
                    />

                    <XeroRatesToCreate requiredRates={data.required_rates ?? []} />

                    <XeroNextStep allMapped={unmapped.length === 0 && rateTypes.length > 0} />

                    <Card className="mb-6">
                        <CardHeader>
                            <CardTitle>Rate mapping</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            {rateTypes.map((rateType) => (
                                <div
                                    key={rateType}
                                    className="grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-3 sm:items-center"
                                >
                                    <label className="text-sm font-medium">
                                        {RATE_TYPE_LABELS[rateType] ?? rateType}
                                    </label>
                                    <NativeSelect
                                        value={selection[rateType] ?? ""}
                                        onChange={(e) =>
                                            setOverrides((prev) => ({
                                                ...prev,
                                                [rateType]: e.target.value,
                                            }))
                                        }
                                    >
                                        <option value="">Not mapped</option>
                                        {data.earnings_rates.map((rate) => (
                                            <option key={rate.earnings_rate_id} value={rate.earnings_rate_id}>
                                                {rate.name}
                                                {rate.type_of_units ? ` (${rate.type_of_units})` : ""}
                                            </option>
                                        ))}
                                    </NativeSelect>
                                </div>
                            ))}

                            {unsavedSuggestions.length > 0 && (
                                <div className="flex items-start gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 p-3 text-sm">
                                    <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
                                    <p className="text-[hsl(var(--muted-foreground))]">
                                        <strong>
                                            {unsavedSuggestions
                                                .map((rt) => RATE_TYPE_LABELS[rt] ?? rt)
                                                .join(", ")}
                                        </strong>{" "}
                                        {unsavedSuggestions.length === 1 ? "was" : "were"} matched to a
                                        Xero rate with the same multiplier and filled in below.{" "}
                                        <strong>Nothing is saved until you click Save mapping</strong> —
                                        check the names look right first.
                                    </p>
                                </div>
                            )}

                            {unmapped.length > 0 && (
                                <div className="flex items-start gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 p-3 text-sm">
                                    <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                                    <p className="text-[hsl(var(--muted-foreground))]">
                                        Not mapped yet:{" "}
                                        <strong>
                                            {unmapped.map((rt) => RATE_TYPE_LABELS[rt] ?? rt).join(", ")}
                                        </strong>
                                        . Any employee with hours at those rates will be skipped when
                                        a payroll is sent to Xero — their pay would be wrong rather
                                        than merely late, so it stops instead of guessing.
                                    </p>
                                </div>
                            )}

                            {unmapped.length === 0 && (
                                <div className="flex items-center gap-2 text-sm text-[hsl(var(--success))]">
                                    <CheckCircle2 size={16} />
                                    Every rate type is mapped.
                                </div>
                            )}

                            <div className="pt-2">
                                <Button onClick={handleSave} loading={saveMutation.isPending}>
                                    Save mapping
                                </Button>
                            </div>
                        </CardContent>
                    </Card>

                    {data.payroll_calendars.length > 0 && (
                        <Card>
                            <CardHeader>
                                <CardTitle>Pay calendars in Xero</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <p className="text-sm text-[hsl(var(--muted-foreground))] mb-3">
                                    Shown for reference. Each employee&apos;s calendar is set in Xero,
                                    and the pay run is posted there.
                                </p>
                                <ul className="text-sm space-y-1">
                                    {data.payroll_calendars.map((cal) => (
                                        <li key={cal.payroll_calendar_id}>
                                            <strong>{cal.name}</strong>
                                            {cal.calendar_type ? ` — ${cal.calendar_type}` : ""}
                                        </li>
                                    ))}
                                </ul>
                            </CardContent>
                        </Card>
                    )}
                </>
            )}
        </DashboardLayout>
    );
}
