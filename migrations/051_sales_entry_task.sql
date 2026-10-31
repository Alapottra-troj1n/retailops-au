-- ============================================================================
-- 051 — Sales Entry task
-- ============================================================================
--
-- A fourth kind of shift task, next to 'task', 'order' and 'compliance_log'.
-- The owner adds a "Sales Entry" task to a template (or one-off to a shift);
-- whoever works that shift must photograph the POS end-of-shift docket and the
-- safe-drop slip, check the figures the AI read off them, and submit before
-- they can clock out. See lib/sales-entry.ts and Sales_Entry_Task_Implementation.md.
--
--   ShiftChecklistItem.shift_sale_id   the ShiftSale the task produced. A
--                                      sales_entry task is 'done' ONLY through
--                                      a submission, never by ticking — the
--                                      same rule compliance_log follows.
--   ShiftSale.shift_id / checklist_item_id / entered_by / entered_by_employee_id
--                                      who entered it, for which shift and task.
--   ShiftSale.submitted_at             first submission; updated_at is the last
--                                      edit, edit_count how many resubmissions.
--   ShiftSale.locked_at                set at clock-out — no more edits.
--   ShiftSale.safe_drop_slip_total     the value printed on the separate
--                                      SAFE DROP slip, when it was photographed.
--   ShiftSale.drawer_variance          cash_sales - safe_drop_total: what was
--                                      left in the drawer above the float.
--   ShiftSale.variance_flagged         |variance| >= the business threshold.
--   ShiftSale.image_purged_at          when the 30-day cleanup removed the photo.
--   Business.sales_variance_threshold  default $2.00. Exactly $2.00 flags.
--   Business.sales_reminder_enabled    the "Enter your sales" push, on by default.
--   Business.sales_reminder_lead_minutes  how long before the shift ends it is
--                                      sent, 30 by default (10–240). The owner
--                                      sets both in Settings → Sales Entry.
--
-- Docket photos stay in the private "sales-dockets" bucket and are purged after
-- 30 days by the cleanup-proofs cron, the same cycle as task proof photos.
--
-- Additive and idempotent. Rollback:
--   ALTER TABLE "ShiftChecklistItem" DROP COLUMN IF EXISTS shift_sale_id;
--   ALTER TABLE "ShiftSale" DROP COLUMN IF EXISTS shift_id, DROP COLUMN IF EXISTS checklist_item_id,
--     DROP COLUMN IF EXISTS entered_by, DROP COLUMN IF EXISTS entered_by_employee_id,
--     DROP COLUMN IF EXISTS submitted_at, DROP COLUMN IF EXISTS locked_at,
--     DROP COLUMN IF EXISTS edit_count, DROP COLUMN IF EXISTS safe_drop_slip_total,
--     DROP COLUMN IF EXISTS drawer_variance, DROP COLUMN IF EXISTS variance_flagged,
--     DROP COLUMN IF EXISTS image_purged_at;
--   (restore 024's shiftsale_image_pathed: source <> 'image' OR image_path IS NOT NULL)
--   ALTER TABLE "Business" DROP COLUMN IF EXISTS sales_variance_threshold,
--     DROP COLUMN IF EXISTS sales_reminder_enabled, DROP COLUMN IF EXISTS sales_reminder_lead_minutes;
-- ============================================================================

-- ── 1. item_type accepts 'sales_entry' ──────────────────────────────────────
-- No migration in this repo created a CHECK on item_type, but the live schema
-- predates the migrations folder. If one exists, widen it rather than fail.
DO $$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT con.conname, rel.relname
        FROM pg_constraint con
        JOIN pg_class rel ON rel.oid = con.conrelid
        WHERE rel.relname IN ('ShiftChecklistItem', 'ChecklistTemplateItem')
          AND con.contype = 'c'
          AND pg_get_constraintdef(con.oid) ILIKE '%item_type%'
    LOOP
        EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', r.relname, r.conname);
        EXECUTE format(
            'ALTER TABLE %I ADD CONSTRAINT %I CHECK (item_type IS NULL OR item_type IN (''task'', ''order'', ''compliance_log'', ''sales_entry''))',
            r.relname, r.conname
        );
    END LOOP;
END $$;

-- ── 2. Task → sale link ─────────────────────────────────────────────────────
ALTER TABLE "ShiftChecklistItem"
    ADD COLUMN IF NOT EXISTS shift_sale_id uuid REFERENCES "ShiftSale"(shift_sale_id) ON DELETE SET NULL;

-- ── 3. Who entered the sale, for which shift ────────────────────────────────
ALTER TABLE "ShiftSale"
    ADD COLUMN IF NOT EXISTS shift_id               uuid REFERENCES "Shift"(shift_id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS checklist_item_id      uuid,
    ADD COLUMN IF NOT EXISTS entered_by             uuid REFERENCES "User"(user_id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS entered_by_employee_id character varying REFERENCES "Employee"(employee_id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS submitted_at           timestamptz,
    ADD COLUMN IF NOT EXISTS locked_at              timestamptz,
    ADD COLUMN IF NOT EXISTS edit_count             integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS safe_drop_slip_total   numeric(10,2),
    ADD COLUMN IF NOT EXISTS drawer_variance        numeric(10,2),
    ADD COLUMN IF NOT EXISTS variance_flagged       boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS image_purged_at        timestamptz;

-- The 30-day photo purge clears image_path on 'image' rows. 024 required every
-- 'image' row to keep a path; a purged one now records when it went instead.
ALTER TABLE "ShiftSale" DROP CONSTRAINT IF EXISTS shiftsale_image_pathed;
ALTER TABLE "ShiftSale" ADD CONSTRAINT shiftsale_image_pathed CHECK (
    source <> 'image' OR image_path IS NOT NULL OR image_purged_at IS NOT NULL
);

-- One sale per sales task.
CREATE UNIQUE INDEX IF NOT EXISTS shiftsale_checklist_item_uniq
    ON "ShiftSale" (checklist_item_id)
    WHERE checklist_item_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS shiftsale_shift_idx
    ON "ShiftSale" (shift_id)
    WHERE shift_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS shiftsale_flagged_idx
    ON "ShiftSale" (business_id, trading_date)
    WHERE variance_flagged;

COMMENT ON COLUMN "ShiftSale".drawer_variance IS
    'cash_sales - safe_drop_total. The safe drop should take out every cash sale so the drawer returns to its opening float; a positive value is cash left in the drawer, negative is more dropped than taken.';
COMMENT ON COLUMN "ShiftSale".variance_flagged IS
    'True when |drawer_variance| >= Business.sales_variance_threshold, or the safe-drop slip disagrees with the docket by that much. The owner is notified.';

-- ── 4. Threshold ────────────────────────────────────────────────────────────
ALTER TABLE "Business"
    ADD COLUMN IF NOT EXISTS sales_variance_threshold numeric(10,2) NOT NULL DEFAULT 2.00,
    ADD COLUMN IF NOT EXISTS sales_reminder_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS sales_reminder_lead_minutes integer NOT NULL DEFAULT 30;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'business_sales_variance_threshold_positive'
    ) THEN
        ALTER TABLE "Business"
            ADD CONSTRAINT business_sales_variance_threshold_positive
            CHECK (sales_variance_threshold > 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'business_sales_reminder_lead_range'
    ) THEN
        ALTER TABLE "Business"
            ADD CONSTRAINT business_sales_reminder_lead_range
            CHECK (sales_reminder_lead_minutes BETWEEN 10 AND 240);
    END IF;
END $$;

-- ── Verify ──────────────────────────────────────────────────────────────────
-- EXPECTED: 1, 11, 3
SELECT
    (SELECT count(*) FROM information_schema.columns
      WHERE table_name = 'ShiftChecklistItem' AND column_name = 'shift_sale_id')            AS task_link,
    (SELECT count(*) FROM information_schema.columns
      WHERE table_name = 'ShiftSale' AND column_name IN (
        'shift_id','checklist_item_id','entered_by','entered_by_employee_id','submitted_at',
        'locked_at','edit_count','safe_drop_slip_total','drawer_variance','variance_flagged',
        'image_purged_at'))                                                                  AS sale_columns,
    (SELECT count(*) FROM information_schema.columns
      WHERE table_name = 'Business' AND column_name IN (
        'sales_variance_threshold','sales_reminder_enabled','sales_reminder_lead_minutes'))  AS business_settings;
