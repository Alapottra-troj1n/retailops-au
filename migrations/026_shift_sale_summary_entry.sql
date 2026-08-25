-- ============================================================================
-- MIGRATION 026 — allow summary shift entry
-- ============================================================================
-- WHY
--   Migration 024 modelled a shift as a full POS docket, so gross_sales,
--   nett_sales and register_number are NOT NULL. That is right for a docket
--   read from a photograph, which carries all three.
--
--   It is wrong for how the owner actually works day to day. The store's
--   spreadsheet records four things per shift — date, clerk, cash sales, card
--   sales — and computes the total. There is no gross, no rounding and no
--   register column in it. Forcing those fields makes the quickest, most
--   common entry the most laborious one, and invites a made-up number in a
--   column that is supposed to be evidence.
--
--   After this, a shift can be recorded at either level of detail:
--
--     SUMMARY  cash_sales + eftpos_sales (+ optional safe drop, notes).
--              gross/nett/register stay NULL, meaning "not captured" rather
--              than a fabricated figure.
--
--     FULL     everything the docket prints, as the photo path supplies.
--
--   Daily and weekly totals are unaffected either way: rollUpDaily() in
--   lib/sales-engine.ts has always summed cash_sales + eftpos_sales and never
--   read nett_sales, so a summary shift totals exactly like a full one.
--
-- WHY NULL AND NOT ZERO
--   NULL is the point. reconcileShift() SKIPS a check whose inputs are null,
--   so a summary shift is simply not reconciled — there is nothing to check.
--   Defaulting these to 0 instead would make every arithmetic identity pass
--   trivially and the review form would report "this docket balances" about a
--   shift nobody checked, which is worse than saying nothing.
--
-- SAFETY
--   Purely permissive: three NOT NULL constraints dropped. Every existing row
--   stays valid, no data is rewritten, and the partial unique indexes are
--   untouched (they already skip NULLs).
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: gross_notnull YES, nett_notnull YES, register_notnull YES

SELECT
  (SELECT CASE WHEN is_nullable = 'NO' THEN 'YES' ELSE 'no' END
     FROM information_schema.columns
     WHERE table_schema='public' AND table_name='ShiftSale'
       AND column_name='gross_sales')                                   AS gross_notnull,
  (SELECT CASE WHEN is_nullable = 'NO' THEN 'YES' ELSE 'no' END
     FROM information_schema.columns
     WHERE table_schema='public' AND table_name='ShiftSale'
       AND column_name='nett_sales')                                    AS nett_notnull,
  (SELECT CASE WHEN is_nullable = 'NO' THEN 'YES' ELSE 'no' END
     FROM information_schema.columns
     WHERE table_schema='public' AND table_name='ShiftSale'
       AND column_name='register_number')                               AS register_notnull;


-- ══════════════════════ STEP 2 — relax the docket-only columns ══════════════════════

ALTER TABLE "ShiftSale" ALTER COLUMN gross_sales     DROP NOT NULL;
ALTER TABLE "ShiftSale" ALTER COLUMN nett_sales      DROP NOT NULL;
ALTER TABLE "ShiftSale" ALTER COLUMN register_number DROP NOT NULL;

COMMENT ON COLUMN "ShiftSale".gross_sales IS
    'As PRINTED on the docket. NULL on a summary entry, where the owner recorded only cash and card. Never computed — see nett_sales.';
COMMENT ON COLUMN "ShiftSale".nett_sales IS
    'As PRINTED on the docket, never computed from gross + rounding: storing the printed value is what makes a mismatch detectable. NULL on a summary entry, which means "not captured" and causes reconcileShift() to skip the checks that need it. Daily totals never read this column — they sum cash_sales + eftpos_sales.';
COMMENT ON COLUMN "ShiftSale".register_number IS
    'Lane/register as printed, e.g. "Lane #02". NULL on a summary entry; the store''s spreadsheet has no register column.';


-- ══════════════════════ STEP 3 — verification ══════════════════════
-- EXPECTED: gross_nullable YES, nett_nullable YES, register_nullable YES,
--           operator_notnull YES, indexes 3

SELECT
  (SELECT CASE WHEN is_nullable = 'YES' THEN 'YES' ELSE 'no' END
     FROM information_schema.columns
     WHERE table_schema='public' AND table_name='ShiftSale'
       AND column_name='gross_sales')                                   AS gross_nullable,
  (SELECT CASE WHEN is_nullable = 'YES' THEN 'YES' ELSE 'no' END
     FROM information_schema.columns
     WHERE table_schema='public' AND table_name='ShiftSale'
       AND column_name='nett_sales')                                    AS nett_nullable,
  (SELECT CASE WHEN is_nullable = 'YES' THEN 'YES' ELSE 'no' END
     FROM information_schema.columns
     WHERE table_schema='public' AND table_name='ShiftSale'
       AND column_name='register_number')                               AS register_nullable,
  -- operator_label must STAY required: it is the weekly grid's cash column.
  (SELECT CASE WHEN is_nullable = 'NO' THEN 'YES' ELSE 'no' END
     FROM information_schema.columns
     WHERE table_schema='public' AND table_name='ShiftSale'
       AND column_name='operator_label')                                AS operator_notnull,
  (SELECT count(*) FROM pg_indexes WHERE schemaname='public'
     AND indexname IN ('shiftsale_register_shift_uniq',
                       'shiftsale_identifier_uniq',
                       'shiftsale_business_date_idx'))                   AS indexes;


-- ══════════════════════ ROLLBACK ══════════════════════
-- Only safe while no summary entries exist — any row with a NULL in these
-- columns would block the constraint being restored.
--
-- ALTER TABLE "ShiftSale" ALTER COLUMN gross_sales     SET NOT NULL;
-- ALTER TABLE "ShiftSale" ALTER COLUMN nett_sales      SET NOT NULL;
-- ALTER TABLE "ShiftSale" ALTER COLUMN register_number SET NOT NULL;
