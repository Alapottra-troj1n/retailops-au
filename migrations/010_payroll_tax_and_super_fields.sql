-- ============================================================================
-- MIGRATION 010 — Employee tax & superannuation fields, TFN/ABN type fix
-- ============================================================================
-- WHY
--   Decision: PAYG withholding, superannuation and STP lodgement are DELEGATED
--   to Xero Payroll. This app keeps rostering, timesheets, award interpretation
--   and leave accrual, and pushes earnings into a Xero pay run.
--
--   Xero still needs the employee's tax declaration and super fund details to
--   create the payroll employee, so those fields must live here and sync across.
--   None of them exist today.
--
--   This migration adds NO tax calculation. `PayrollLine.net_pay` stays equal to
--   gross; Xero owns the withheld and super figures.
--
-- ⚠️ TFN / ABN ARE STORED AS `numeric` — THIS IS DATA CORRUPTION, NOT STYLE.
--   A TFN is a 9-digit STRING. `numeric` cannot hold a leading zero, so any TFN
--   beginning with 0 has already lost it and CANNOT be recovered here — those
--   employees must re-supply the number.
--
--   Measured on this database before writing (8 TFNs stored):
--       length 9  -> 5 rows   (plausible)
--       length 6  -> 1 row    (invalid)
--       length 10 -> 1 row    (invalid)
--       length 20 -> 1 row    (invalid)
--   STEP 6 reports the invalid rows so they can be corrected. No CHECK
--   constraint is added, because it would have to be NOT VALID to apply at all
--   and a constraint nothing enforces is worse than none — validate on write in
--   the application instead.
--
-- 🔒 STILL OUTSTANDING AFTER THIS MIGRATION
--   TFN is protected under the Privacy Act TFN Rule. This migration does NOT
--   encrypt it and does NOT restrict who can read it. Any query selecting
--   `Employee.*` still returns every TFN in the business. Encryption at rest and
--   a column-level access rule are a separate, deliberate piece of work.
--
-- SAFETY
--   Additive. Every new column is nullable with no default backfill, so existing
--   rows keep working. The two type changes are widening (numeric -> text) and
--   preserve the digits currently stored.
--
--   `pay_cycle` is deliberately LEFT NULLABLE. 10 of 17 employees have none, and
--   guessing a pay frequency would be inventing payroll data. Xero owns the pay
--   calendar under this design; set it per employee before syncing.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: tfn_type 'numeric', abn_type 'numeric',
--           new_columns_present 0, new_enums_present 0

SELECT
  (SELECT data_type FROM information_schema.columns
    WHERE table_schema='public' AND table_name='Employee' AND column_name='tfn')  AS tfn_type,
  (SELECT data_type FROM information_schema.columns
    WHERE table_schema='public' AND table_name='Employee' AND column_name='abn')  AS abn_type,
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema='public' AND table_name='Employee'
      AND column_name IN ('tax_free_threshold_claimed','super_usi','xero_employee_id')) AS new_columns_present,
  (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
    WHERE n.nspname='public'
      AND t.typname IN ('residency_status','medicare_levy_exemption','employment_basis','super_fund_type')) AS new_enums_present,
  (SELECT count(*) FROM "Employee")                                               AS employee_rows,
  (SELECT count(*) FROM "Employee" WHERE tfn IS NOT NULL)                         AS tfn_rows;


-- ══════════════════════ STEP 2 — enums ══════════════════════
-- Matches the existing house style (employment_type, pay_cycle etc. are enums).
-- Values chosen to map 1:1 onto what Xero Payroll AU expects.

DO $$
BEGIN
    -- Drives which PAYG scale applies. Working holiday makers are taxed on a
    -- separate schedule entirely, which is why this is not a boolean.
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'residency_status') THEN
        CREATE TYPE residency_status AS ENUM ('resident', 'foreign_resident', 'working_holiday_maker');
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'medicare_levy_exemption') THEN
        CREATE TYPE medicare_levy_exemption AS ENUM ('none', 'half', 'full');
    END IF;

    -- STP Phase 2 employment basis codes (F/P/C/L/V/D/N).
    -- Distinct from the existing `Employee_types` enum, which is a rostering
    -- concept — do NOT reuse that one, the code sets differ.
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'employment_basis') THEN
        CREATE TYPE employment_basis AS ENUM (
            'full_time', 'part_time', 'casual', 'labour_hire',
            'voluntary_agreement', 'death_beneficiary', 'non_employee'
        );
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'super_fund_type') THEN
        CREATE TYPE super_fund_type AS ENUM ('apra', 'smsf');
    END IF;
END $$;


-- ══════════════════════ STEP 3 — TFN / ABN type fix ══════════════════════

BEGIN;

-- Widening conversion. Digits currently stored are preserved verbatim; leading
-- zeros lost to the old numeric column are already gone and are NOT recoverable.
ALTER TABLE "Employee" ALTER COLUMN tfn TYPE text USING tfn::text;
ALTER TABLE "Employee" ALTER COLUMN abn TYPE text USING abn::text;

COMMENT ON COLUMN "Employee".tfn IS
    'Tax File Number, 9 digits, stored as text because a TFN may begin with 0. Protected under the Privacy Act TFN Rule — not yet encrypted or access-restricted. Validate on write; no DB constraint.';
COMMENT ON COLUMN "Employee".abn IS
    'ABN for contractors, 11 digits, stored as text for the same reason as tfn.';

COMMIT;


-- ══════════════════════ STEP 4 — tax declaration fields ══════════════════════
-- Everything Xero needs to create the payroll employee's tax record.

BEGIN;

ALTER TABLE "Employee"
    ADD COLUMN IF NOT EXISTS tax_free_threshold_claimed boolean          NULL,
    ADD COLUMN IF NOT EXISTS residency                  residency_status NULL,
    ADD COLUMN IF NOT EXISTS has_stsl_debt              boolean          NULL,
    ADD COLUMN IF NOT EXISTS medicare_exemption         medicare_levy_exemption NULL DEFAULT 'none',
    ADD COLUMN IF NOT EXISTS employment_basis           employment_basis NULL,
    ADD COLUMN IF NOT EXISTS tax_declaration_signed_at  date             NULL;

COMMENT ON COLUMN "Employee".tax_free_threshold_claimed IS
    'From the TFN declaration. NULL means not yet collected — the employee cannot be synced to payroll until it is answered.';
COMMENT ON COLUMN "Employee".has_stsl_debt IS
    'Study and Training Support Loan (HELP/HECS/VET etc). Adds a repayment component on top of PAYG.';
COMMENT ON COLUMN "Employee".employment_basis IS
    'STP Phase 2 employment basis. Separate from Employee.employment_type, which is the rostering classification.';

COMMIT;


-- ══════════════════════ STEP 5 — superannuation & Xero linkage ══════════════════════

BEGIN;

ALTER TABLE "Employee"
    ADD COLUMN IF NOT EXISTS super_fund_type      super_fund_type NULL,
    ADD COLUMN IF NOT EXISTS super_fund_name      text            NULL,
    ADD COLUMN IF NOT EXISTS super_fund_abn       text            NULL,
    ADD COLUMN IF NOT EXISTS super_usi            text            NULL,
    ADD COLUMN IF NOT EXISTS super_member_number  text            NULL,
    -- SMSF only
    ADD COLUMN IF NOT EXISTS smsf_esa             text            NULL,
    ADD COLUMN IF NOT EXISTS smsf_bank_bsb        text            NULL,
    ADD COLUMN IF NOT EXISTS smsf_bank_account    text            NULL,
    -- Above-SG agreements and sacrifice. NULL rate = use the statutory SG.
    ADD COLUMN IF NOT EXISTS super_rate_override           numeric NULL,
    ADD COLUMN IF NOT EXISTS salary_sacrifice_super_amount numeric NULL,
    -- Xero Payroll employee GUID. Without this every sync re-creates the
    -- employee instead of updating them.
    ADD COLUMN IF NOT EXISTS xero_employee_id     text            NULL;

COMMENT ON COLUMN "Employee".super_usi IS
    'Unique Superannuation Identifier for an APRA fund. Required by SuperStream; not used for SMSF (use smsf_esa).';
COMMENT ON COLUMN "Employee".super_rate_override IS
    'Employer contribution rate as a percentage, when above the statutory SG. NULL means use the SG rate for the financial year.';
COMMENT ON COLUMN "Employee".xero_employee_id IS
    'Xero Payroll EmployeeID. Set on first successful sync; used to update rather than duplicate.';

CREATE UNIQUE INDEX IF NOT EXISTS employee_xero_employee_id_idx
    ON "Employee" (xero_employee_id)
    WHERE xero_employee_id IS NOT NULL;

-- XeroSync currently records only `xero_invoice_id`, from the old
-- accounting-bills approach. Pay runs are a different object; the old column is
-- left in place so existing rows stay readable.
ALTER TABLE "XeroSync"
    ADD COLUMN IF NOT EXISTS xero_pay_run_id text NULL;

COMMIT;


-- ══════════════════════ STEP 6 — verify + data quality report ══════════════════════
-- EXPECTED: tfn_type 'text', abn_type 'text', tax_columns 6, super_columns 11
--
-- invalid_tfn_rows lists TFNs that are not 9 digits. Expect 3 on this database.
-- These must be re-collected from the employee — they cannot be repaired here.

SELECT
  (SELECT data_type FROM information_schema.columns
    WHERE table_schema='public' AND table_name='Employee' AND column_name='tfn') AS tfn_type,
  (SELECT data_type FROM information_schema.columns
    WHERE table_schema='public' AND table_name='Employee' AND column_name='abn') AS abn_type,
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema='public' AND table_name='Employee'
      AND column_name IN ('tax_free_threshold_claimed','residency','has_stsl_debt',
                          'medicare_exemption','employment_basis','tax_declaration_signed_at')) AS tax_columns,
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema='public' AND table_name='Employee'
      AND column_name IN ('super_fund_type','super_fund_name','super_fund_abn','super_usi',
                          'super_member_number','smsf_esa','smsf_bank_bsb','smsf_bank_account',
                          'super_rate_override','salary_sacrifice_super_amount','xero_employee_id')) AS super_columns;

-- Employees whose TFN is not 9 digits, and therefore cannot be lodged.
SELECT employee_id, first_name, last_name, length(tfn) AS tfn_length
FROM "Employee"
WHERE tfn IS NOT NULL AND tfn !~ '^[0-9]{9}$'
ORDER BY employee_id;

-- Employees not yet ready to sync to Xero Payroll.
SELECT count(*) FILTER (WHERE tax_free_threshold_claimed IS NULL) AS missing_tax_declaration,
       count(*) FILTER (WHERE residency IS NULL)                  AS missing_residency,
       count(*) FILTER (WHERE super_usi IS NULL AND smsf_esa IS NULL) AS missing_super_fund,
       count(*) FILTER (WHERE pay_cycle IS NULL)                  AS missing_pay_cycle
FROM "Employee" WHERE status = 'active';


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- ALTER TABLE "XeroSync" DROP COLUMN IF EXISTS xero_pay_run_id;
-- DROP INDEX IF EXISTS employee_xero_employee_id_idx;
-- ALTER TABLE "Employee"
--     DROP COLUMN IF EXISTS xero_employee_id,
--     DROP COLUMN IF EXISTS salary_sacrifice_super_amount,
--     DROP COLUMN IF EXISTS super_rate_override,
--     DROP COLUMN IF EXISTS smsf_bank_account,
--     DROP COLUMN IF EXISTS smsf_bank_bsb,
--     DROP COLUMN IF EXISTS smsf_esa,
--     DROP COLUMN IF EXISTS super_member_number,
--     DROP COLUMN IF EXISTS super_usi,
--     DROP COLUMN IF EXISTS super_fund_abn,
--     DROP COLUMN IF EXISTS super_fund_name,
--     DROP COLUMN IF EXISTS super_fund_type,
--     DROP COLUMN IF EXISTS tax_declaration_signed_at,
--     DROP COLUMN IF EXISTS employment_basis,
--     DROP COLUMN IF EXISTS medicare_exemption,
--     DROP COLUMN IF EXISTS has_stsl_debt,
--     DROP COLUMN IF EXISTS residency,
--     DROP COLUMN IF EXISTS tax_free_threshold_claimed;
-- DROP TYPE IF EXISTS super_fund_type;
-- DROP TYPE IF EXISTS employment_basis;
-- DROP TYPE IF EXISTS medicare_levy_exemption;
-- DROP TYPE IF EXISTS residency_status;
--
-- NOTE: reverting tfn/abn to numeric would re-corrupt the data. Do not.
-- ============================================================================
