-- ============================================================================
-- MIGRATION 012 — employee home address + Xero super fund mapping
-- ============================================================================
-- WHY
--   Found by reading the xero-node@13.4.0 type definitions, not by guessing:
--
--   1. `PayrollAu.HomeAddress.addressLine1` is REQUIRED (no `?`), and
--      `PayrollAu.Employee.homeAddress` is needed to create a payroll employee.
--      This schema has NO address columns whatsoever — not on Employee, not
--      anywhere. Without them no employee can be pushed to Xero Payroll at all.
--
--   2. `PayrollAu.SuperMembership` requires `superFundID` — a Xero GUID for a
--      fund registered in that tenant. It is NOT the USI. Migration 010 stored
--      `super_usi`, which is the right thing to collect from the employee, but
--      it has to be resolved against the tenant's fund list (getSuperfunds /
--      createSuperfund) and the resulting GUID cached. Re-resolving on every
--      sync would be an extra API round trip per employee per run.
--
--   Also note, for whoever builds the sync: `TaxDeclaration` has NO medicare
--   levy field. `Employee.medicare_exemption` from migration 010 is still worth
--   holding for payslip/reporting purposes, but it does not map to Xero.
--
-- SAFETY
--   Purely additive, all nullable. Nothing reads these yet.
--
--   `addressLine1` being required by Xero does NOT make it required here — an
--   employee record is legitimately incomplete until onboarding finishes. The
--   readiness query in STEP 3 is how you find who cannot yet be synced.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: address_columns 0, fund_column 0

SELECT
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema='public' AND table_name='Employee'
      AND column_name IN ('address_line_1','address_line_2','suburb','state_region','postcode','country')) AS address_columns,
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema='public' AND table_name='Employee'
      AND column_name = 'xero_super_fund_id') AS fund_column;


-- ══════════════════════ STEP 2 — add the columns ══════════════════════

BEGIN;

ALTER TABLE "Employee"
    ADD COLUMN IF NOT EXISTS address_line_1 text NULL,
    ADD COLUMN IF NOT EXISTS address_line_2 text NULL,
    ADD COLUMN IF NOT EXISTS suburb         text NULL,
    ADD COLUMN IF NOT EXISTS state_region   text NULL,
    ADD COLUMN IF NOT EXISTS postcode       text NULL,
    ADD COLUMN IF NOT EXISTS country        text NULL DEFAULT 'Australia',
    ADD COLUMN IF NOT EXISTS xero_super_fund_id text NULL;

COMMENT ON COLUMN "Employee".address_line_1 IS
    'Required by Xero Payroll AU (HomeAddress.addressLine1) before an employee can be created there. Nullable here because a record is legitimately incomplete until onboarding finishes.';
COMMENT ON COLUMN "Employee".state_region IS
    'Australian state code — maps to PayrollAu HomeAddress.region (NSW, VIC, QLD, SA, WA, TAS, NT, ACT).';
COMMENT ON COLUMN "Employee".xero_super_fund_id IS
    'Xero SuperFundID GUID, resolved from super_usi against the tenant fund list and cached. Not the USI itself.';

COMMIT;


-- ══════════════════════ STEP 3 — verify + readiness report ══════════════════════
-- EXPECTED: address_columns 6, fund_column 1

SELECT
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema='public' AND table_name='Employee'
      AND column_name IN ('address_line_1','address_line_2','suburb','state_region','postcode','country')) AS address_columns,
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema='public' AND table_name='Employee'
      AND column_name = 'xero_super_fund_id') AS fund_column;

-- Who cannot yet be pushed to Xero Payroll, and why.
SELECT
  count(*)                                                      AS active_employees,
  count(*) FILTER (WHERE dob IS NULL)                           AS missing_dob,
  count(*) FILTER (WHERE address_line_1 IS NULL)                AS missing_address,
  count(*) FILTER (WHERE tax_free_threshold_claimed IS NULL)    AS missing_tax_declaration,
  count(*) FILTER (WHERE residency IS NULL)                     AS missing_residency,
  count(*) FILTER (WHERE super_usi IS NULL AND smsf_esa IS NULL) AS missing_super_fund,
  count(*) FILTER (WHERE tfn IS NULL)                           AS missing_tfn
FROM "Employee"
WHERE status = 'active';


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- ALTER TABLE "Employee"
--     DROP COLUMN IF EXISTS xero_super_fund_id,
--     DROP COLUMN IF EXISTS country,
--     DROP COLUMN IF EXISTS postcode,
--     DROP COLUMN IF EXISTS state_region,
--     DROP COLUMN IF EXISTS suburb,
--     DROP COLUMN IF EXISTS address_line_2,
--     DROP COLUMN IF EXISTS address_line_1;
-- ============================================================================
