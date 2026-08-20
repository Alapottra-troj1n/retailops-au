-- ============================================================================
-- MIGRATION 013 — map our rate types to Xero earnings rates
-- ============================================================================
-- WHY
--   To push a timesheet into Xero Payroll, every line needs an `earningsRateID`
--   (PayrollAu.TimesheetLine). That is a GUID belonging to ONE Xero tenant, and
--   the rates are named by whoever set up that tenant — "Ordinary Hours",
--   "Saturday", "Sunday Penalty", whatever they chose. There is no fixed list and
--   no reliable name match, so it cannot be derived. The owner has to state, once
--   per business, which Xero rate each of our rate types corresponds to.
--
--   Our side is already the right shape: `TimeSheet` holds one row per employee
--   per day with `rate_type`, `actual_hours` and `overtime_hours`. So the mapping
--   is small — the four `Rate_types` values plus overtime.
--
-- WHY `rate_type` IS text HERE, NOT THE `Rate_types` ENUM
--   Overtime is not a member of that enum — it is a separate hours column on
--   TimeSheet — but it needs its own Xero earnings rate. Widening the enum would
--   change the meaning of a column used by the roster and timesheet engines, to
--   solve a problem that only exists in this mapping. A CHECK constraint keeps
--   the values honest without that coupling.
--
-- SAFETY
--   New table only. Nothing reads it until the Xero payroll sync is switched on,
--   and no business is connected to Xero yet (XeroConfig is empty), so this
--   cannot affect anything currently running.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: table_exists 0

SELECT
  (SELECT count(*) FROM information_schema.tables
    WHERE table_schema='public' AND table_name='XeroEarningsMapping') AS table_exists,
  (SELECT count(*) FROM "XeroConfig")                                 AS businesses_connected;


-- ══════════════════════ STEP 2 — the mapping table ══════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS "XeroEarningsMapping" (
    mapping_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id           uuid NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    -- One of the Rate_types labels, or 'overtime'. Note the enum label really is
    -- 'public Holiday' — mixed case, with a space — so it is spelled that way
    -- here to match what TimeSheet.rate_type actually contains.
    rate_type             text NOT NULL,
    xero_earnings_rate_id text NOT NULL,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT xero_earnings_mapping_rate_type_check
        CHECK (rate_type IN ('weekday', 'saturday', 'sunday', 'public Holiday', 'overtime')),
    CONSTRAINT xero_earnings_mapping_unique
        UNIQUE (business_id, rate_type)
);

COMMENT ON TABLE "XeroEarningsMapping" IS
    'Per-business mapping from our TimeSheet.rate_type to a Xero Payroll AU earningsRateID. Set by the owner from the rates that exist in their Xero tenant; cannot be derived, because the rate names are tenant-defined.';

CREATE INDEX IF NOT EXISTS xero_earnings_mapping_business_idx
    ON "XeroEarningsMapping" (business_id);

-- Match the isolation applied to XeroConfig and XeroSync.
ALTER TABLE "XeroEarningsMapping" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Business Isolation for XeroEarningsMapping"
    ON "XeroEarningsMapping"
    FOR ALL
    TO authenticated
    USING (business_id = get_user_business_id());

COMMIT;


-- ══════════════════════ STEP 3 — verify ══════════════════════
-- EXPECTED: table_exists 1, rls_enabled true, policy_count 1, constraints 2

SELECT
  (SELECT count(*) FROM information_schema.tables
    WHERE table_schema='public' AND table_name='XeroEarningsMapping')        AS table_exists,
  (SELECT c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname='XeroEarningsMapping')            AS rls_enabled,
  (SELECT count(*) FROM pg_policies WHERE tablename='XeroEarningsMapping')   AS policy_count,
  (SELECT count(*) FROM pg_constraint
    WHERE conrelid='"XeroEarningsMapping"'::regclass
      AND conname IN ('xero_earnings_mapping_rate_type_check',
                      'xero_earnings_mapping_unique'))                        AS constraints;


-- ============================================================================
-- ROLLBACK
-- ============================================================================
-- DROP TABLE IF EXISTS "XeroEarningsMapping";
-- ============================================================================
