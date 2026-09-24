"use client";

import React from "react";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { validateTfn, validateAbn } from "@/lib/utils/tax-id";
import { AU_STATES } from "@/lib/utils/au-states";

/**
 * Home address, TFN declaration and superannuation fields.
 *
 * Shared between the owner's employee editor and the employee's own onboarding
 * form, because Xero Payroll needs exactly the same set from both routes and two
 * copies would drift. Every field here exists because
 * `app/api/xero/sync-employees` cannot create a payroll employee without it —
 * see `readinessProblems` in that file for the matching checks.
 *
 * Presentational only: it reads `data` and calls `updateField`, matching how the
 * surrounding pages already manage form state.
 */

export interface PayrollDetailsFieldsProps {
    data: Record<string, any>;
    updateField: (field: string, value: any) => void;
    /** Hide the address block when a page collects it elsewhere. */
    showAddress?: boolean;
    /**
     * Hide the TFN/ABN inputs. The onboarding form already collects both across
     * three conditional branches; rendering them again here would put two inputs
     * for the same number on one page, bound to different state.
     */
    showTaxIds?: boolean;
    /**
     * What each of the three blocks is wrapped in. Defaults to the plain
     * headed section the onboarding form has always shown; the owner's
     * employee page passes its collapsible section instead.
     */
    Shell?: React.ComponentType<SectionShellProps>;
}

export interface SectionShellProps {
    title: string;
    description: string;
    children: React.ReactNode;
}

function DefaultShell({ title, description, children }: SectionShellProps) {
    return (
        <section className={sectionWrap}>
            <div>
                <h3 className={sectionHeading}>{title}</h3>
                <p className={sectionSub}>{description}</p>
            </div>
            {children}
        </section>
    );
}

const sectionHeading = "text-lg font-bold text-[hsl(var(--foreground))]";
const sectionSub = "text-sm text-[hsl(var(--muted-foreground))]";
const sectionWrap = "space-y-6 pt-6 border-t border-[hsl(var(--border))]";
const grid = "grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6";
const fieldLabel = "text-sm font-medium text-[hsl(var(--foreground))]";

/** Inline validity hint. Blank is not an error — these are collected over time. */
function TaxIdHint({ value, kind }: { value: unknown; kind: "tfn" | "abn" }) {
    const raw = String(value ?? "").trim();
    if (raw === "") return null;

    const result = kind === "tfn" ? validateTfn(raw) : validateAbn(raw);
    if (result.valid) {
        return <p className="text-xs text-[hsl(var(--success))] mt-1">Checksum valid</p>;
    }
    return <p className="text-xs text-[hsl(var(--danger))] mt-1">{result.reason}</p>;
}

export function PayrollDetailsFields({
    data,
    updateField,
    showAddress = true,
    showTaxIds = true,
    Shell = DefaultShell,
}: PayrollDetailsFieldsProps) {
    const isSmsf = data.super_fund_type === "smsf";

    return (
        <>
            {showAddress && (
                <Shell title="Home Address" description="Required before this employee can be sent to payroll.">
                    <div className={grid}>
                        <Input
                            label="Address Line 1"
                            value={data.address_line_1 || ""}
                            onChange={(e) => updateField("address_line_1", e.target.value)}
                        />
                        <Input
                            label="Address Line 2"
                            value={data.address_line_2 || ""}
                            onChange={(e) => updateField("address_line_2", e.target.value)}
                        />
                        <Input
                            label="Suburb"
                            value={data.suburb || ""}
                            onChange={(e) => updateField("suburb", e.target.value)}
                        />
                        <div className="space-y-1.5">
                            <label className={fieldLabel}>State</label>
                            <NativeSelect
                                value={data.state_region || ""}
                                onChange={(e) => updateField("state_region", e.target.value)}
                            >
                                <option value="">Not set</option>
                                {AU_STATES.map((s) => (
                                    <option key={s} value={s}>{s}</option>
                                ))}
                            </NativeSelect>
                        </div>
                        <Input
                            label="Postcode"
                            value={data.postcode || ""}
                            onChange={(e) => updateField("postcode", e.target.value)}
                        />
                        <Input
                            label="Country"
                            value={data.country ?? "Australia"}
                            onChange={(e) => updateField("country", e.target.value)}
                        />
                    </div>
                </Shell>
            )}

            <Shell
                title="Tax Declaration"
                description="From the employee's TFN declaration. These determine how much tax is withheld, so they are answered by the employee, not assumed."
            >
                <div className={grid}>
                    {showTaxIds && (
                        <>
                            <div>
                                <Input
                                    label="Tax File Number"
                                    value={data.tfn || ""}
                                    onChange={(e) => updateField("tfn", e.target.value)}
                                    placeholder="9 digits"
                                />
                                <TaxIdHint value={data.tfn} kind="tfn" />
                            </div>

                            <div>
                                <Input
                                    label="ABN (contractors)"
                                    value={data.abn || ""}
                                    onChange={(e) => updateField("abn", e.target.value)}
                                    placeholder="11 digits"
                                />
                                <TaxIdHint value={data.abn} kind="abn" />
                            </div>
                        </>
                    )}

                    <div className="space-y-1.5">
                        <label className={fieldLabel}>Residency for tax purposes</label>
                        <NativeSelect
                            value={data.residency || ""}
                            onChange={(e) => updateField("residency", e.target.value)}
                        >
                            <option value="">Not set</option>
                            <option value="resident">Australian resident</option>
                            <option value="foreign_resident">Foreign resident</option>
                            <option value="working_holiday_maker">Working holiday maker</option>
                        </NativeSelect>
                    </div>

                    <div className="space-y-1.5">
                        <label className={fieldLabel}>Claims the tax-free threshold?</label>
                        <NativeSelect
                            // Tri-state on purpose: "" means not yet asked, which is
                            // different from answering No. Only a real answer is sent.
                            value={
                                data.tax_free_threshold_claimed === true ? "yes"
                                    : data.tax_free_threshold_claimed === false ? "no"
                                        : ""
                            }
                            onChange={(e) =>
                                updateField(
                                    "tax_free_threshold_claimed",
                                    e.target.value === "" ? null : e.target.value === "yes"
                                )
                            }
                        >
                            <option value="">Not answered</option>
                            <option value="yes">Yes</option>
                            <option value="no">No</option>
                        </NativeSelect>
                    </div>

                    <div className="space-y-1.5">
                        <label className={fieldLabel}>Has a study/training loan (HELP, STSL)?</label>
                        <NativeSelect
                            value={
                                data.has_stsl_debt === true ? "yes"
                                    : data.has_stsl_debt === false ? "no"
                                        : ""
                            }
                            onChange={(e) =>
                                updateField(
                                    "has_stsl_debt",
                                    e.target.value === "" ? null : e.target.value === "yes"
                                )
                            }
                        >
                            <option value="">Not answered</option>
                            <option value="yes">Yes</option>
                            <option value="no">No</option>
                        </NativeSelect>
                    </div>

                    <div className="space-y-1.5">
                        <label className={fieldLabel}>Employment basis (STP)</label>
                        <NativeSelect
                            value={data.employment_basis || ""}
                            onChange={(e) => updateField("employment_basis", e.target.value)}
                        >
                            <option value="">Not set</option>
                            <option value="full_time">Full time</option>
                            <option value="part_time">Part time</option>
                            <option value="casual">Casual</option>
                            <option value="labour_hire">Labour hire</option>
                            <option value="non_employee">Non-employee</option>
                        </NativeSelect>
                    </div>

                    <div className="space-y-1.5">
                        <label className={fieldLabel}>Medicare levy exemption</label>
                        <NativeSelect
                            value={data.medicare_exemption || "none"}
                            onChange={(e) => updateField("medicare_exemption", e.target.value)}
                        >
                            <option value="none">None</option>
                            <option value="half">Half</option>
                            <option value="full">Full</option>
                        </NativeSelect>
                    </div>

                    <Input
                        label="Declaration signed on"
                        type="date"
                        value={data.tax_declaration_signed_at || ""}
                        onChange={(e) => updateField("tax_declaration_signed_at", e.target.value)}
                    />
                </div>
            </Shell>

            <Shell title="Superannuation" description="The fund employer contributions are paid into.">
                <div className={grid}>
                    <div className="space-y-1.5">
                        <label className={fieldLabel}>Fund type</label>
                        <NativeSelect
                            value={data.super_fund_type || ""}
                            onChange={(e) => updateField("super_fund_type", e.target.value)}
                        >
                            <option value="">Not set</option>
                            <option value="apra">Regulated fund (APRA)</option>
                            <option value="smsf">Self-managed (SMSF)</option>
                        </NativeSelect>
                    </div>

                    <Input
                        label="Fund name"
                        value={data.super_fund_name || ""}
                        onChange={(e) => updateField("super_fund_name", e.target.value)}
                    />
                    <Input
                        label="Member number"
                        value={data.super_member_number || ""}
                        onChange={(e) => updateField("super_member_number", e.target.value)}
                    />

                    {/* USI identifies an APRA fund; an SMSF uses an ESA instead. */}
                    {!isSmsf && (
                        <Input
                            label="USI"
                            value={data.super_usi || ""}
                            onChange={(e) => updateField("super_usi", e.target.value)}
                            placeholder="Unique Superannuation Identifier"
                        />
                    )}

                    {isSmsf && (
                        <>
                            <Input
                                label="Fund ABN"
                                value={data.super_fund_abn || ""}
                                onChange={(e) => updateField("super_fund_abn", e.target.value)}
                            />
                            <Input
                                label="Electronic Service Address (ESA)"
                                value={data.smsf_esa || ""}
                                onChange={(e) => updateField("smsf_esa", e.target.value)}
                            />
                            <Input
                                label="SMSF BSB"
                                value={data.smsf_bank_bsb || ""}
                                onChange={(e) => updateField("smsf_bank_bsb", e.target.value)}
                            />
                            <Input
                                label="SMSF Account Number"
                                value={data.smsf_bank_account || ""}
                                onChange={(e) => updateField("smsf_bank_account", e.target.value)}
                            />
                        </>
                    )}

                    <Input
                        label="Contribution rate override (%)"
                        type="number"
                        step="0.01"
                        value={data.super_rate_override ?? ""}
                        onChange={(e) =>
                            updateField(
                                "super_rate_override",
                                e.target.value === "" ? null : Number(e.target.value)
                            )
                        }
                        placeholder="Blank = statutory rate"
                    />
                    <Input
                        label="Salary sacrifice per pay ($)"
                        type="number"
                        step="0.01"
                        value={data.salary_sacrifice_super_amount ?? ""}
                        onChange={(e) =>
                            updateField(
                                "salary_sacrifice_super_amount",
                                e.target.value === "" ? null : Number(e.target.value)
                            )
                        }
                    />
                </div>
            </Shell>
        </>
    );
}
