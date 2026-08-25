-- ============================================================================
-- MIGRATION 025 — drop the POS operator mapping
-- ============================================================================
-- WHY
--   Migration 024 introduced "PosOperator" (docket label -> Employee) and
--   "ShiftSaleOperator" (which operators ran a shift) so that per-clerk cash
--   could eventually be attributed to a person.
--
--   That machinery is not wanted. The owner enters the shift figures and the
--   app calculates; nobody needs to maintain a roster of clerk aliases first,
--   and requiring one would mean a shift cannot be recorded until an unrelated
--   setup screen has been visited.
--
--   "ShiftSale".operator_label already stores the operator VERBATIM as the
--   docket prints it, and that string alone is enough to produce the weekly
--   grid's per-clerk cash columns. It also handles the store's shared-drawer
--   case for free: the docket says "Clerk 1 and 2", the owner types
--   "Clerk 1 and 2", and that becomes its own column — which is exactly what
--   their spreadsheet has always done.
--
--   What is given up: cash cannot be tied to an Employee record, so there is
--   no per-employee sales reporting. That was speculative; it was not asked
--   for, and the label-only model can be extended later without rework because
--   operator_label is retained on every row.
--
-- SAFETY
--   Both tables were created minutes ago by migration 024 and hold no rows —
--   STEP 1 asserts that before anything is dropped. "ShiftSale" is untouched.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: posoperator_rows 0, junction_rows 0, shiftsale 1
-- If either row count is non-zero, STOP: someone has begun mapping clerks and
-- this drop would discard their work.

SELECT
  (SELECT count(*) FROM "PosOperator")                                  AS posoperator_rows,
  (SELECT count(*) FROM "ShiftSaleOperator")                            AS junction_rows,
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='ShiftSale')            AS shiftsale;


-- ══════════════════════ STEP 2 — drop, junction first ══════════════════════
-- ShiftSaleOperator references PosOperator, so it goes first.

DROP TABLE IF EXISTS "ShiftSaleOperator";
DROP TABLE IF EXISTS "PosOperator";

COMMENT ON COLUMN "ShiftSale".operator_label IS
    'The operator VERBATIM as the docket prints it ("Clerk 2", or "Clerk 1 and 2" for a shared drawer). This string is the whole clerk dimension: rollUpDaily() in lib/sales-engine.ts groups the weekly grid''s cash columns by it. There is deliberately no mapping to Employee — see migration 025.';


-- ══════════════════════ STEP 3 — verification ══════════════════════
-- EXPECTED: posoperator 0, junction 0, shiftsale 1, shiftsale_policies 1

SELECT
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='PosOperator')          AS posoperator,
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='ShiftSaleOperator')    AS junction,
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='ShiftSale')            AS shiftsale,
  (SELECT count(*) FROM pg_policies
     WHERE schemaname='public' AND tablename='ShiftSale')               AS shiftsale_policies;


-- ══════════════════════ ROLLBACK ══════════════════════
-- Re-run STEP 2 and STEP 4 of migration 024 to recreate both tables. No data
-- is recoverable, but there was none.
