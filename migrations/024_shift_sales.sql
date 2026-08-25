-- ============================================================================
-- MIGRATION 024 — per-shift sales capture
-- ============================================================================
-- WHY
--   Sales are recorded today as one number per day, hand-typed into
--   POST /api/sales from a POS end-of-shift docket. Everything else the docket
--   carries — the cash/card split, which clerk ran the drawer, cash counted
--   against cash expected, EFTPOS settled against EFTPOS sold, GST collected
--   against GST-inclusive sales — is discarded at the point of entry. So a
--   drawer that is $40 short looks exactly like a quiet day.
--
--   The store keeps that detail in a weekly spreadsheet instead, re-typed by
--   hand, where nothing checks it. This migration gives the docket somewhere to
--   live so it is entered once and never re-typed.
--
-- THE DESIGN POINT: NOTHING HERE IS A GENERATED COLUMN
--   nett_sales is stored AS PRINTED, not computed from gross_sales + rounding.
--   That is deliberate and load-bearing. The docket satisfies four independent
--   arithmetic identities:
--
--       nett_sales      = gross_sales + rounding
--       nett_sales      = cash_sales + eftpos_sales
--       cash_in_drawer  = opening_float + cash_sales - safe_drop_total
--       nett_sales      = gst_ex_sales + gst_inc_sales
--
--   Those identities are what make the figures trustworthy — including figures
--   read off a photograph by a vision model, whose self-reported confidence is
--   not calibrated but whose arithmetic either closes or does not. A generated
--   column would make the identity unfalsifiable: a misread gross figure would
--   be silently absorbed into a recomputed nett instead of failing a check.
--
--   The checks therefore live in lib/sales-engine.ts (pure, tested against a
--   real docket) and NOT in CHECK constraints. A shift that does not reconcile
--   must still be RECORDABLE — it is evidence of a real problem — and must
--   surface as a warning on a saved row, not as a rejected insert the user
--   cannot act on.
--
-- IDENTITY
--   (business_id, register_number, shift_number) — NOT (..., trading_date, ...).
--   The trading date of a shift crossing midnight is a judgment call; the shift
--   number printed on the docket is not. Including the date would let one
--   physical shift be filed twice under two different dates and satisfy the
--   constraint both times, which is the exact duplicate the constraint exists
--   to prevent. trading_date is derived from shift_start in the business
--   timezone, is reviewer-overridable, and gets its own plain index because
--   every read filters on it.
--
--   Both unique indexes are PARTIAL. A shift keyed in by hand with no docket in
--   front of the user has no shift number and no shift identifier, and must
--   still be recordable. NULLs do not collide with each other in Postgres, so
--   the partial index permits any number of hand-keyed shifts while still
--   catching a genuine re-entry of the same docket.
--
-- SalesData
--   Kept, unchanged in shape, as the per-day rollup, so that
--   /api/analytics/labour-vs-revenue and /api/dashboard/summary keep working
--   untouched. It gains `source` so that its two writers — the shift rollup and
--   the existing manual 3-field form — have ONE owner per day instead of
--   racing and silently overwriting each other.
--
--   The rollup is app code (lib/sales-rollup.ts), not a trigger. This repo has
--   no triggers at all in 23 migrations; migrations are applied by hand; and
--   SalesData carries cogs/top_skus that no shift can supply and that a trigger
--   would have to be careful not to destroy. Derived money belongs where a
--   vitest test can reach it and where a developer reading app/api/ will find
--   it.
--
-- SAFETY
--   Purely additive. Three new tables that nothing reads until the routes ship,
--   plus one nullable-with-default column on SalesData. No data is rewritten.
--   Verified before writing: SalesData currently holds 0 rows and has no
--   triggers, so the `source` default cannot misattribute existing history.
-- ============================================================================


-- ══════════════════════ STEP 1 — preconditions ══════════════════════
-- EXPECTED: shiftsale 0, posoperator 0, junction 0, salesdata 1,
--           salesdata_source 0, employee_pk_type 'character varying',
--           salesdata_triggers 0, has_biz_fn 1

SELECT
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='ShiftSale')            AS shiftsale,
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='PosOperator')          AS posoperator,
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='ShiftSaleOperator')    AS junction,
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='SalesData')            AS salesdata,
  (SELECT count(*) FROM information_schema.columns
     WHERE table_schema='public' AND table_name='SalesData'
       AND column_name='source')                                        AS salesdata_source,
  (SELECT data_type FROM information_schema.columns
     WHERE table_schema='public' AND table_name='Employee'
       AND column_name='employee_id')                                   AS employee_pk_type,
  (SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
     WHERE c.relname='SalesData' AND NOT t.tgisinternal)                AS salesdata_triggers,
  (SELECT count(*) FROM pg_proc
     WHERE proname='get_user_business_id')                              AS has_biz_fn;


-- ══════════════════════ STEP 2 — PosOperator ══════════════════════
--
-- The docket prints `Operator: Clerk 2` and `RUN BY: #06 Clerk 2`. That is a
-- POS operator code, unrelated to the Employee table. This maps one to the
-- other so per-clerk cash can eventually be attributed to a person.
--
-- employee_id is NULLABLE on purpose: an unmapped operator must never block
-- recording a shift. It only suppresses attribution for that operator, and
-- surfaces as an "unmapped operators" prompt in the settings UI.

CREATE TABLE IF NOT EXISTS "PosOperator" (
    pos_operator_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id      uuid NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    operator_label   text NOT NULL,
    operator_code    text,
    display_name     text,
    employee_id      character varying REFERENCES "Employee"(employee_id) ON DELETE SET NULL,
    sort_order       integer NOT NULL DEFAULT 0,
    status           text NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active','inactive')),
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz
);

COMMENT ON TABLE "PosOperator" IS
    'Maps a POS operator as PRINTED on the docket ("Clerk 2", code "06") to an Employee. employee_id is nullable on purpose: an unmapped operator must never block recording a shift, it only suppresses attribution for that operator.';
COMMENT ON COLUMN "PosOperator".operator_label IS
    'Verbatim from the docket Operator: line. The join key when matching an extracted docket to a known clerk.';
COMMENT ON COLUMN "PosOperator".employee_id IS
    'character varying, not uuid — Employee has a text primary key. A uuid column here would fail to create.';

-- lower() so "clerk 2" and "Clerk 2" cannot both exist and split one clerk's
-- takings across two columns in the weekly grid.
CREATE UNIQUE INDEX IF NOT EXISTS posoperator_business_label_uniq
    ON "PosOperator" (business_id, lower(operator_label));
CREATE INDEX IF NOT EXISTS posoperator_business_status_idx
    ON "PosOperator" (business_id, status);
CREATE INDEX IF NOT EXISTS posoperator_employee_idx
    ON "PosOperator" (employee_id) WHERE employee_id IS NOT NULL;

ALTER TABLE "PosOperator" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Business Isolation for PosOperator" ON "PosOperator";
CREATE POLICY "Business Isolation for PosOperator" ON "PosOperator"
    FOR ALL TO authenticated
    USING (business_id = get_user_business_id())
    WITH CHECK (business_id = get_user_business_id());


-- ══════════════════════ STEP 3 — ShiftSale ══════════════════════
--
-- One POS end-of-shift docket, stored as printed. Column names match
-- ShiftReportFigures in lib/sales-engine.ts exactly so there is no mapping
-- layer between the form, the engine and this table.

CREATE TABLE IF NOT EXISTS "ShiftSale" (
    shift_sale_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id          uuid NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,

    -- ── identity, as printed ──
    trading_date         date NOT NULL,
    register_number      text NOT NULL,
    shift_number         integer,
    shift_identifier     text,
    receipt_number       text,
    z_report_label       text,
    shift_start          timestamptz,
    shift_end            timestamptz,

    -- ── operator, as printed ──
    operator_label       text NOT NULL,
    operator_code        text,

    -- ── GROSS SALES RECONCILIATION ──
    gross_sales          numeric(10,2) NOT NULL,
    rounding             numeric(10,2) NOT NULL DEFAULT 0,
    nett_sales           numeric(10,2) NOT NULL,

    -- ── NETT SALES RECONCILIATION ──
    cash_count           integer       NOT NULL DEFAULT 0,
    cash_sales           numeric(10,2) NOT NULL DEFAULT 0,
    eftpos_count         integer       NOT NULL DEFAULT 0,
    eftpos_sales         numeric(10,2) NOT NULL DEFAULT 0,

    -- ── CASH RECONCILIATION ──
    opening_float        numeric(10,2) NOT NULL DEFAULT 0,
    safe_drop_count      integer       NOT NULL DEFAULT 0,
    safe_drop_total      numeric(10,2) NOT NULL DEFAULT 0,
    cash_in_drawer       numeric(10,2),

    -- ── EFTPOS RECONCILIATION ──
    eftpos_in_drawer     numeric(10,2),

    -- ── GST RECONCILIATION ──
    gst_ex_sales         numeric(10,2),
    gst_inc_sales        numeric(10,2),
    gst_collected        numeric(10,2),

    -- ── SECURITY TRANSACTIONS ──
    error_correct_count  integer       NOT NULL DEFAULT 0,
    error_correct_total  numeric(10,2) NOT NULL DEFAULT 0,
    cancel_count         integer       NOT NULL DEFAULT 0,
    cancel_total         numeric(10,2) NOT NULL DEFAULT 0,
    no_sale_count        integer       NOT NULL DEFAULT 0,

    -- ── CLERK PAYOUTS — free-form, one object per printed payout line ──
    payouts              jsonb NOT NULL DEFAULT '[]'::jsonb,

    -- ── provenance ──
    -- 'image' rows were extracted from a photograph and then confirmed by a
    -- human; the raw extraction is retained so a later dispute can be traced
    -- back to what the model actually read.
    source               text NOT NULL DEFAULT 'manual'
                         CHECK (source IN ('manual','image')),
    image_bucket         text,
    image_path           text,
    extraction_model     text,
    extraction_payload   jsonb,
    extraction_confidence jsonb,
    reviewed_by          uuid REFERENCES "User"(user_id) ON DELETE SET NULL,
    reviewed_at          timestamptz NOT NULL DEFAULT now(),
    notes                text,

    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz,

    -- Counts are counts. Money is deliberately unconstrained: a negative or
    -- absurd figure is a reconciliation FINDING, not an insert to reject.
    CONSTRAINT shiftsale_counts_nonneg CHECK (
        cash_count >= 0 AND eftpos_count >= 0 AND safe_drop_count >= 0
        AND error_correct_count >= 0 AND cancel_count >= 0 AND no_sale_count >= 0
    ),
    CONSTRAINT shiftsale_image_pathed CHECK (
        source <> 'image' OR image_path IS NOT NULL
    )
);

COMMENT ON TABLE "ShiftSale" IS
    'One POS end-of-shift docket, stored as printed. Nothing here is generated: every reconciliation (nett = gross + rounding, cash + eftpos = nett, float + cash - drops = drawer, gst_ex + gst_inc = nett) is CHECKED in lib/sales-engine.ts, not enforced here, so a mismatch surfaces as a warning on a real row instead of a rejected insert the user cannot act on.';
COMMENT ON COLUMN "ShiftSale".nett_sales IS
    'As PRINTED on the docket, never computed from gross_sales + rounding. Storing the printed value is what makes the mismatch detectable; deriving it would silently absorb a misread gross figure.';
COMMENT ON COLUMN "ShiftSale".trading_date IS
    'Local date of shift_start in the business timezone, reviewer-overridable. Deliberately NOT part of the row identity — see the migration header.';
COMMENT ON COLUMN "ShiftSale".operator_label IS
    'Verbatim docket string, always stored even when no PosOperator matches. ShiftSaleOperator carries the resolved mapping; this is the fallback label the weekly grid uses when nothing is mapped.';
COMMENT ON COLUMN "ShiftSale".extraction_confidence IS
    'Per-field {field: 0..1} self-reported by the vision model. ADVISORY ONLY — a value is trusted because the docket''s own arithmetic reconciles, not because the model said 0.99. See reconcileShift() in lib/sales-engine.ts.';

-- Partial: hand-keyed shifts have no shift_number and must not collide.
CREATE UNIQUE INDEX IF NOT EXISTS shiftsale_register_shift_uniq
    ON "ShiftSale" (business_id, register_number, shift_number)
    WHERE shift_number IS NOT NULL;

-- The strongest dedupe available to the image path: the docket's own
-- Shift identifier (001000C6A2E80DE0) is unique per shift and is read for free.
CREATE UNIQUE INDEX IF NOT EXISTS shiftsale_identifier_uniq
    ON "ShiftSale" (business_id, shift_identifier)
    WHERE shift_identifier IS NOT NULL;

CREATE INDEX IF NOT EXISTS shiftsale_business_date_idx
    ON "ShiftSale" (business_id, trading_date);

ALTER TABLE "ShiftSale" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Business Isolation for ShiftSale" ON "ShiftSale";
CREATE POLICY "Business Isolation for ShiftSale" ON "ShiftSale"
    FOR ALL TO authenticated
    USING (business_id = get_user_business_id())
    WITH CHECK (business_id = get_user_business_id());


-- ══════════════════════ STEP 4 — ShiftSaleOperator ══════════════════════
--
-- A junction, not a single nullable pos_operator_id on ShiftSale, because of
-- the store's "Cash Sales - Clerk 1 and 2" column: one drawer, two clerks.
--
-- The cheaper alternative — inventing a third "Clerk 1 and 2" PosOperator row —
-- was rejected: it throws away the per-employee attribution that mapping exists
-- for, and needs another alias row for every future pairing (1+3, 2+3, ...).

CREATE TABLE IF NOT EXISTS "ShiftSaleOperator" (
    shift_sale_operator_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id      uuid NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    shift_sale_id    uuid NOT NULL REFERENCES "ShiftSale"(shift_sale_id) ON DELETE CASCADE,
    pos_operator_id  uuid NOT NULL REFERENCES "PosOperator"(pos_operator_id) ON DELETE CASCADE,
    created_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (shift_sale_id, pos_operator_id)
);

COMMENT ON TABLE "ShiftSaleOperator" IS
    'Which POS operators ran a shift: one row for a solo shift, two for a shared drawer. business_id is denormalised so RLS and the explicit .eq(business_id) filter both work without a join.';

CREATE INDEX IF NOT EXISTS shiftsaleoperator_shift_idx
    ON "ShiftSaleOperator" (shift_sale_id);
CREATE INDEX IF NOT EXISTS shiftsaleoperator_operator_idx
    ON "ShiftSaleOperator" (business_id, pos_operator_id);

ALTER TABLE "ShiftSaleOperator" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Business Isolation for ShiftSaleOperator" ON "ShiftSaleOperator";
CREATE POLICY "Business Isolation for ShiftSaleOperator" ON "ShiftSaleOperator"
    FOR ALL TO authenticated
    USING (business_id = get_user_business_id())
    WITH CHECK (business_id = get_user_business_id());


-- ══════════════════════ STEP 5 — SalesData gains an owner ══════════════════════
--
-- Two writers now own SalesData.total_sales for a given day. Without an
-- explicit owner they race and the last one silently wins, which would show up
-- as a daily total that changes on its own.

ALTER TABLE "SalesData" ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual';
ALTER TABLE "SalesData" DROP CONSTRAINT IF EXISTS salesdata_source_check;
ALTER TABLE "SalesData" ADD CONSTRAINT salesdata_source_check
    CHECK (source IN ('manual','shift_rollup'));

COMMENT ON COLUMN "SalesData".source IS
    'Who owns total_sales for this day. shift_rollup means syncDailySales() in lib/sales-rollup.ts recomputed it from ShiftSale and POST /api/sales must refuse (409) rather than overwrite it. manual means the 3-field quick-entry form owns it, which is how pre-launch history is backfilled.';
COMMENT ON COLUMN "SalesData".total_sales IS
    'Daily total. When source = shift_rollup this is SUM(ShiftSale.cash_sales + ShiftSale.eftpos_sales) for the trading date. cogs and top_skus have no shift source and are preserved untouched by the rollup.';


-- ══════════════════════ STEP 6 — verification ══════════════════════
-- EXPECTED: shiftsale 1, posoperator 1, junction 1, salesdata_source 1,
--           policies 3, uniq_indexes 3, shiftsale_rows 0, bad_source 0

SELECT
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='ShiftSale')            AS shiftsale,
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='PosOperator')          AS posoperator,
  (SELECT count(*) FROM information_schema.tables
     WHERE table_schema='public' AND table_name='ShiftSaleOperator')    AS junction,
  (SELECT count(*) FROM information_schema.columns
     WHERE table_schema='public' AND table_name='SalesData'
       AND column_name='source')                                        AS salesdata_source,
  (SELECT count(*) FROM pg_policies WHERE schemaname='public'
     AND tablename IN ('ShiftSale','PosOperator','ShiftSaleOperator'))  AS policies,
  (SELECT count(*) FROM pg_indexes WHERE schemaname='public'
     AND indexname IN ('shiftsale_register_shift_uniq',
                       'shiftsale_identifier_uniq',
                       'posoperator_business_label_uniq'))              AS uniq_indexes,
  (SELECT count(*) FROM "ShiftSale")                                    AS shiftsale_rows,
  (SELECT count(*) FROM "SalesData"
     WHERE source NOT IN ('manual','shift_rollup'))                     AS bad_source;


-- ══════════════════════ ROLLBACK ══════════════════════
-- Dropping SalesData.source reinstates the silent race between the shift rollup
-- and the manual quick-entry form, so revert lib/sales-rollup.ts with it.
--
-- DROP TABLE IF EXISTS "ShiftSaleOperator";
-- DROP TABLE IF EXISTS "ShiftSale";
-- DROP TABLE IF EXISTS "PosOperator";
-- ALTER TABLE "SalesData" DROP CONSTRAINT IF EXISTS salesdata_source_check;
-- ALTER TABLE "SalesData" DROP COLUMN IF EXISTS source;
