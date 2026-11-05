-- ============================================================================
-- 054 — Sales Entry: the owner approves or rejects each submitted entry
-- ============================================================================
--
-- A Sales Entry submitted by the person on the shift now waits for the owner.
--
--   ShiftSale.approval_status   'pending'  — submitted, not yet decided
--                               'approved' — counts in every sales total
--                               'rejected' — sent back; the person fixes and
--                                            resubmits (back to 'pending')
--   approval_decided_by         User who approved or rejected
--   approval_decided_at         when
--   rejection_reason            the owner's reason, shown to the person
--
-- Only 'approved' rows count in the daily rollup, the Sales page, the
-- dashboard and the analytics. Existing rows and rows the owner types on the
-- Sales page default to 'approved', so nothing already counted changes.
--
-- The app reads every sale as approved on a database without this column.
--
-- Additive and idempotent. Rollback:
--   ALTER TABLE "ShiftSale"
--     DROP COLUMN IF EXISTS approval_status,
--     DROP COLUMN IF EXISTS approval_decided_by,
--     DROP COLUMN IF EXISTS approval_decided_at,
--     DROP COLUMN IF EXISTS rejection_reason;
-- ============================================================================

ALTER TABLE "ShiftSale"
    ADD COLUMN IF NOT EXISTS approval_status text NOT NULL DEFAULT 'approved',
    ADD COLUMN IF NOT EXISTS approval_decided_by uuid,
    ADD COLUMN IF NOT EXISTS approval_decided_at timestamptz,
    ADD COLUMN IF NOT EXISTS rejection_reason text;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'shiftsale_approval_status_check'
    ) THEN
        ALTER TABLE "ShiftSale"
            ADD CONSTRAINT shiftsale_approval_status_check
            CHECK (approval_status IN ('pending', 'approved', 'rejected'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS shiftsale_business_approval_idx
    ON "ShiftSale" (business_id, approval_status);

COMMENT ON COLUMN "ShiftSale".approval_status IS
    'pending | approved | rejected. Only approved rows count in sales totals. Sales Entry task submissions start pending (migration 054).';

-- Verify (expect 4 columns and 1 constraint):
--   SELECT count(*) FROM information_schema.columns
--    WHERE table_name = 'ShiftSale'
--      AND column_name IN ('approval_status','approval_decided_by','approval_decided_at','rejection_reason');
--   SELECT count(*) FROM pg_constraint WHERE conname = 'shiftsale_approval_status_check';
