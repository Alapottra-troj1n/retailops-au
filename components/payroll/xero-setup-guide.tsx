"use client";

import React from "react";
import Link from "next/link";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CheckCircle2, Circle, AlertTriangle, ExternalLink, ArrowRight } from "lucide-react";

/**
 * The step-by-step Xero payroll setup guide.
 *
 * WHY A LIVE CHECKLIST AND NOT A HELP PAGE
 *   Setting this up spans two systems. Half the steps happen inside Xero, where
 *   this app cannot see the click but CAN see the result — an earnings rate
 *   either exists in the tenant or it does not. Static instructions leave the
 *   owner guessing which half they have done; every step below reports its real
 *   state, read from the tenant and the database.
 *
 * WHY THE NUMBERS ARE NOT HARD-CODED
 *   The multipliers come from this business's own EmployeeRateHistory, via
 *   `requiredXeroRates`. Telling an owner to create "Saturday 1.25" when their
 *   award says 1.3 would be worse than saying nothing: Xero computes
 *   `ordinary x multiplier`, so a mismatch does not error — it pays the wrong
 *   amount, on every weekend, until somebody checks a payslip by hand.
 */

export interface RequiredRateView {
    rate_type: string;
    label: string;
    multiplier: number | null;
    conflicting_multipliers: number[];
    suggested_name: string;
    xero_rate_type: "RATEPERUNIT" | "MULTIPLE";
    earnings_category: string;
    matched_rate_id: string | null;
}

export interface EmployeeReadiness {
    active: number;
    complete: number;
    synced_to_xero: number;
}

interface Props {
    connected: boolean;
    payrollEnabled: boolean;
    requiredRates: RequiredRateView[];
    mappedRateTypes: string[];
    readiness: EmployeeReadiness;
}

type StepState = "done" | "todo" | "blocked";

function StepIcon({ state }: { state: StepState }) {
    if (state === "done") {
        return <CheckCircle2 size={18} className="text-[hsl(var(--success))] shrink-0 mt-0.5" />;
    }
    if (state === "blocked") {
        return <AlertTriangle size={18} className="text-[hsl(var(--warning,45_93%_47%))] shrink-0 mt-0.5" />;
    }
    return <Circle size={18} className="text-[hsl(var(--muted-foreground))] shrink-0 mt-0.5" />;
}

function Step({
    n,
    title,
    state,
    where,
    children,
}: {
    n: number;
    title: string;
    state: StepState;
    where: "Xero" | "Here";
    children: React.ReactNode;
}) {
    return (
        <div className="flex gap-3">
            <StepIcon state={state} />
            <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">
                        {n}. {title}
                    </span>
                    <span
                        className={
                            "rounded px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide " +
                            (where === "Xero"
                                ? "bg-[hsl(var(--muted))] text-[hsl(var(--muted-foreground))]"
                                : "bg-[hsl(var(--primary))]/10 text-[hsl(var(--primary))]")
                        }
                    >
                        {where === "Xero" ? "in Xero" : "in this app"}
                    </span>
                    {state === "done" && (
                        <span className="text-[11px] text-[hsl(var(--success))]">done</span>
                    )}
                </div>
                <div className="mt-1 text-sm text-[hsl(var(--muted-foreground))] space-y-2">
                    {children}
                </div>
            </div>
        </div>
    );
}

export function XeroSetupGuide({
    connected,
    payrollEnabled,
    requiredRates,
    mappedRateTypes,
    readiness,
}: Props) {
    const missingInXero = requiredRates.filter((r) => !r.matched_rate_id);
    const unmapped = requiredRates.filter((r) => !mappedRateTypes.includes(r.rate_type));
    const conflicts = requiredRates.filter((r) => r.conflicting_multipliers.length > 0);

    // Steps are reported strictly from observed state. A step is never shown as
    // done because an earlier one is.
    const ratesExist: StepState = !payrollEnabled
        ? "blocked"
        : missingInXero.length === 0
          ? "done"
          : "todo";
    const mapped: StepState = unmapped.length === 0 && requiredRates.length > 0 ? "done" : "todo";
    const detailsDone: StepState =
        readiness.active > 0 && readiness.complete === readiness.active ? "done" : "todo";
    const syncedDone: StepState =
        readiness.active > 0 && readiness.synced_to_xero > 0 ? "done" : "todo";

    return (
        <Card className="mb-6">
            <CardHeader>
                <CardTitle>Setting up Xero Payroll</CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
                <p className="text-sm text-[hsl(var(--muted-foreground))]">
                    This app works out <strong>hours and pay rates</strong> from your rosters and
                    timesheets. Xero calculates <strong>PAYG tax, superannuation</strong> and lodges{" "}
                    <strong>Single Touch Payroll</strong> with the ATO. These steps connect the two.
                </p>

                <div className="space-y-4">
                    <Step n={1} title="Connect Xero" state={connected ? "done" : "todo"} where="Here">
                        {connected ? (
                            <p>Connected.</p>
                        ) : (
                            <p>
                                Connect from{" "}
                                <Link href="/owner/settings" className="underline">
                                    Settings
                                </Link>
                                . Choose the organisation you run payroll in.
                            </p>
                        )}
                    </Step>

                    <Step
                        n={2}
                        title="Check the organisation has Payroll"
                        state={!connected ? "todo" : payrollEnabled ? "done" : "blocked"}
                        where="Xero"
                    >
                        {payrollEnabled ? (
                            <p>Payroll is active on this organisation.</p>
                        ) : (
                            <p>
                                Xero reports no Payroll subscription on the connected organisation.
                                Nothing below can work until you reconnect to one that has it.
                            </p>
                        )}
                    </Step>

                    <Step n={3} title="Create your earnings rates" state={ratesExist} where="Xero">
                        <p>
                            An <strong>earnings rate</strong> is Xero&apos;s name for a kind of pay —
                            the label on a payslip line. A Xero timesheet carries{" "}
                            <em>hours and a pay item</em>, never a dollar figure, so each of your pay
                            types needs one to attach to.
                        </p>
                        {missingInXero.length === 0 ? (
                            <p>Every rate you need already exists in Xero.</p>
                        ) : (
                            <p>
                                <strong>{missingInXero.length}</strong> still to create — the exact
                                values are in the table below.
                            </p>
                        )}
                    </Step>

                    <Step n={4} title="Map each pay type to a Xero rate" state={mapped} where="Here">
                        <p>
                            Xero rate IDs cannot be guessed from a name, so you state the match once.
                            {unmapped.length > 0 && (
                                <>
                                    {" "}
                                    Still to map:{" "}
                                    <strong>{unmapped.map((r) => r.label).join(", ")}</strong>.
                                </>
                            )}
                        </p>
                    </Step>

                    <Step n={5} title="Complete employee payroll details" state={detailsDone} where="Here">
                        <p>
                            Xero needs a date of birth, home address, tax declaration and residency
                            for each person, plus a pay rate.{" "}
                            <strong>
                                {readiness.complete} of {readiness.active}
                            </strong>{" "}
                            active employees are ready.{" "}
                            <Link href="/owner/employees" className="underline">
                                Employees
                            </Link>
                        </p>
                    </Step>

                    <Step n={6} title="Send employees to Xero" state={syncedDone} where="Here">
                        <p>
                            Creates each person in Xero Payroll and pushes their pay rate, so Xero
                            uses <em>your</em> rate rather than its own.{" "}
                            <strong>{readiness.synced_to_xero}</strong> synced so far. Anyone
                            incomplete is skipped with the reason listed.
                        </p>
                    </Step>

                    <Step n={7} title="Assign each employee a pay calendar" state="todo" where="Xero">
                        <p>
                            Open each synced employee in Xero and set their{" "}
                            <strong>pay calendar</strong> (weekly, fortnightly, monthly). This app
                            does not set it — Xero decides which pay run an employee belongs to, and{" "}
                            <strong>
                                an employee with no calendar is simply left out of every pay run
                            </strong>
                            , with no error to say so.
                        </p>
                        <p>
                            This app cannot see whether you have done it, so the step stays unticked.
                        </p>
                    </Step>

                    <Step n={8} title="Approve a payroll, then send it" state="todo" where="Here">
                        <p>
                            Approved timesheets become a payroll here. Sending it pushes the hours to
                            Xero as timesheets, one per employee.
                        </p>
                    </Step>

                    <Step n={9} title="Post the pay run in Xero" state="todo" where="Xero">
                        <p>
                            The last step is <strong>deliberately manual</strong>. Posting a pay run
                            moves money and lodges an STP report with the ATO, so a person reviews it
                            in Xero first. This app never posts on your behalf.
                        </p>
                    </Step>
                </div>

                {/*
                  * Stated up front, not discovered on a payslip. Each of these is
                  * collected or calculated by this app and does NOT reach Xero, so
                  * a pay run built only from what we push would be short.
                  */}
                <div className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 p-3 text-sm">
                    <p className="font-medium">What this app does not send to Xero</p>
                    <ul className="mt-2 space-y-1.5 text-[hsl(var(--muted-foreground))] list-disc pl-5">
                        <li>
                            <strong>Paid leave.</strong> Leave is priced here and included in the
                            payroll total, but only worked hours are pushed. Enter leave directly in
                            Xero for the same period, or the pay run will be short by the leave
                            amount.
                        </li>
                        <li>
                            <strong>Salary sacrifice and custom super rates.</strong> Recorded
                            against the employee here for your records; set them on the employee in
                            Xero as well, since Xero is what calculates super.
                        </li>
                        <li>
                            <strong>Allowances, deductions, bonuses and terminations.</strong> Not
                            modelled here at all. Add them in Xero.
                        </li>
                    </ul>
                </div>

                {conflicts.length > 0 && (
                    <div className="flex items-start gap-2 rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 p-3 text-sm">
                        <AlertTriangle size={16} className="mt-0.5 shrink-0" />
                        <div className="text-[hsl(var(--muted-foreground))]">
                            <p className="font-medium text-[hsl(var(--foreground))]">
                                Your employees don&apos;t all share the same multiplier
                            </p>
                            {conflicts.map((c) => (
                                <p key={c.rate_type} className="mt-1">
                                    <strong>{c.label}</strong> is set to{" "}
                                    {c.conflicting_multipliers.join(", ")} across different employees.
                                    A Xero earnings rate holds one multiplier for the whole
                                    organisation, so whichever you create, someone will be paid the
                                    other one&apos;s figure. Align the rates under Pay Scale History
                                    before going further.
                                </p>
                            ))}
                        </div>
                    </div>
                )}
            </CardContent>
        </Card>
    );
}

/**
 * The exact rates to create in Xero, with this business's own multipliers.
 */
export function XeroRatesToCreate({ requiredRates }: { requiredRates: RequiredRateView[] }) {
    const missing = requiredRates.filter((r) => !r.matched_rate_id);

    if (missing.length === 0) return null;

    return (
        <Card className="mb-6">
            <CardHeader>
                <CardTitle>Create these in Xero</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
                <p className="text-sm text-[hsl(var(--muted-foreground))]">
                    In Xero: <strong>Payroll → Payroll settings → Pay Items → Earnings → Add</strong>,
                    then choose <strong>Ordinary Time Earnings</strong>. These multipliers are read
                    from your own pay scales — they are not defaults.
                </p>

                <div className="overflow-x-auto">
                    <table className="w-full text-sm border-collapse">
                        <thead>
                            <tr className="border-b border-[hsl(var(--border))] text-left">
                                <th className="py-2 pr-4 font-medium">Name</th>
                                <th className="py-2 pr-4 font-medium">Rate Type</th>
                                <th className="py-2 pr-4 font-medium">Multiplier</th>
                                <th className="py-2 font-medium">Category</th>
                            </tr>
                        </thead>
                        <tbody>
                            {missing.map((r) => (
                                <tr key={r.rate_type} className="border-b border-[hsl(var(--border))]">
                                    <td className="py-2 pr-4 font-medium">{r.suggested_name}</td>
                                    <td className="py-2 pr-4 text-[hsl(var(--muted-foreground))]">
                                        {r.xero_rate_type === "MULTIPLE"
                                            ? "Multiple of employee's ordinary earnings rate"
                                            : "Rate per unit (Hours)"}
                                    </td>
                                    <td className="py-2 pr-4 font-mono">
                                        {r.multiplier === null ? "—" : r.multiplier.toFixed(4)}
                                    </td>
                                    <td className="py-2 text-[hsl(var(--muted-foreground))]">
                                        {r.earnings_category}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>

                <div className="rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--muted))]/40 p-3 text-sm text-[hsl(var(--muted-foreground))] space-y-2">
                    <p>
                        <strong className="text-[hsl(var(--foreground))]">
                            Leave both exemption boxes unticked.
                        </strong>{" "}
                        &ldquo;Ordinary Time Earnings&rdquo; is what tells Xero the superannuation
                        guarantee applies. Marking a weekend rate as overtime instead means no super
                        accrues on it — the ATO treats that as a shortfall.
                    </p>
                    <p>
                        <strong className="text-[hsl(var(--foreground))]">
                            Choose &ldquo;Multiple of…&rdquo;, not &ldquo;Rate per unit&rdquo;.
                        </strong>{" "}
                        A multiple lets Xero calculate from the hourly rate this app sends. A fixed
                        rate per unit would need a dollar figure typed into Xero, which stops matching
                        yours the first time someone gets a pay rise.
                    </p>
                </div>

                <a
                    href="https://payroll.xero.com/PayItems"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-sm underline"
                >
                    Open Pay Items in Xero <ExternalLink size={13} />
                </a>
            </CardContent>
        </Card>
    );
}

/** Where to go once the mapping is saved. */
export function XeroNextStep({ allMapped }: { allMapped: boolean }) {
    if (!allMapped) return null;

    return (
        <Card className="mb-6">
            <CardContent className="py-4 flex flex-wrap items-center gap-3 text-sm">
                <CheckCircle2 size={18} className="text-[hsl(var(--success))] shrink-0" />
                <span className="flex-1 min-w-[16rem]">
                    Mapping complete. Next, send your employees to Xero, then approve a payroll and
                    send it.
                </span>
                <Link
                    href="/owner/employees"
                    className="inline-flex items-center gap-1.5 underline shrink-0"
                >
                    Employees <ArrowRight size={14} />
                </Link>
            </CardContent>
        </Card>
    );
}
