/**
 * The Employee columns API routes return, and the subset they let a caller update.
 *
 * This list was previously copy-pasted as a literal string into six route files
 * (employees/[id] x3, managers, managers/[id], and the paginated employees list).
 * Migrations 010 and 012 added seventeen columns for the Xero Payroll handoff —
 * tax declaration, superannuation and home address — and a duplicated list means
 * a column added to five copies and missed in the sixth reads as "the field did
 * not save" with nothing in the logs.
 *
 * `select('*')` is deliberately NOT used instead: these routes return employee
 * records to managers, and an explicit list is what keeps a future sensitive
 * column from being exposed the moment it is created.
 */

/** Identity, contact and employment. */
const CORE_COLUMNS = [
    'employee_id',
    'first_name',
    'last_name',
    'phone',
    'email',
    'dob',
    'emergency_contact_name',
    'emergency_contact_phone',
    'employment_type',
    'role_title',
    'pay_cycle',
    'start_date',
    'end_date',
    'created_at',
    'updated_at',
    'business_id',
    'user_id',
    'status',
] as const;

/** Bank details — owner/self only, gated separately in the routes. */
const BANK_COLUMNS = [
    'bank_account_name',
    'bank_bsb',
    'bank_account_number',
] as const;

/** Tax identifiers and the TFN declaration (migration 010). */
const TAX_COLUMNS = [
    'abn',
    'tfn',
    'tax_free_threshold_claimed',
    'residency',
    'has_stsl_debt',
    'medicare_exemption',
    'employment_basis',
    'tax_declaration_signed_at',
] as const;

/** Superannuation fund details (migration 010). */
const SUPER_COLUMNS = [
    'super_fund_type',
    'super_fund_name',
    'super_fund_abn',
    'super_usi',
    'super_member_number',
    'smsf_esa',
    'smsf_bank_bsb',
    'smsf_bank_account',
    'super_rate_override',
    'salary_sacrifice_super_amount',
] as const;

/** Home address — required by Xero Payroll AU (migration 012). */
const ADDRESS_COLUMNS = [
    'address_line_1',
    'address_line_2',
    'suburb',
    'state_region',
    'postcode',
    'country',
] as const;

/** Xero linkage. Read-only to API callers — only the sync routes write these. */
const XERO_COLUMNS = ['xero_employee_id', 'xero_super_fund_id'] as const;

/** Everything an employee-returning endpoint selects. */
export const EMPLOYEE_SELECT = [
    ...CORE_COLUMNS,
    ...BANK_COLUMNS,
    ...TAX_COLUMNS,
    ...SUPER_COLUMNS,
    ...ADDRESS_COLUMNS,
    ...XERO_COLUMNS,
].join(', ');

/**
 * The same record without bank, tax or superannuation identifiers.
 *
 * For callers who reached an employee route through an IMPLIED grant rather
 * than by holding the Employees module — a custom role granted Roster needs the
 * staff list to build a roster from, and must not thereby be handed everyone's
 * TFN, bank account and super membership number. See impliedReadModules() in
 * lib/permissions/modules.ts.
 *
 * Address is kept: it is ordinary contact detail, and the same shape the
 * employee list has always returned.
 */
export const EMPLOYEE_SELECT_REDACTED = [
    ...CORE_COLUMNS,
    ...ADDRESS_COLUMNS,
].join(', ');

/**
 * Fields a PUT may change, excluding bank details (gated on role by the caller).
 *
 * Deliberately omits `employee_id`, `business_id`, `user_id`, `start_date`,
 * `role`, and the `xero_*` columns: identity and tenancy are not editable, and
 * the Xero ids are owned by the sync routes — letting a client set
 * `xero_employee_id` would silently repoint an employee at someone else's Xero
 * payroll record.
 */
export const EMPLOYEE_UPDATABLE_FIELDS: string[] = [
    'first_name',
    'last_name',
    'phone',
    'email',
    'emergency_contact_name',
    'emergency_contact_phone',
    'employment_type',
    'role_title',
    'pay_cycle',
    'end_date',
    'status',
    'dob',
    ...TAX_COLUMNS,
    ...SUPER_COLUMNS,
    ...ADDRESS_COLUMNS,
];

/** Bank fields, pushed onto the updatable list only for owners and self-service. */
export const EMPLOYEE_BANK_FIELDS: string[] = [...BANK_COLUMNS];

/**
 * The fields rendered by `components/payroll/payroll-details-fields.tsx`.
 *
 * Exported so a form that only sends CHANGED fields knows to compare these too.
 * The owner's employee editor does exactly that, and a field missing from its
 * comparison list is silently never saved — which is indistinguishable from a
 * broken input.
 */
export const PAYROLL_DETAIL_FIELDS: string[] = [
    ...TAX_COLUMNS,
    ...SUPER_COLUMNS,
    ...ADDRESS_COLUMNS,
];

/**
 * The subset an employee may fill in about themselves during onboarding or from
 * their profile. Excludes employment terms (`employment_type`, `pay_cycle`,
 * `status`, `end_date`) — those are the employer's to set.
 */
export const EMPLOYEE_SELF_SERVICE_FIELDS: string[] = [
    'phone',
    'dob',
    'emergency_contact_name',
    'emergency_contact_phone',
    ...BANK_COLUMNS,
    ...TAX_COLUMNS,
    ...SUPER_COLUMNS,
    ...ADDRESS_COLUMNS,
];
