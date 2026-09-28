-- ============================================================================
-- 041 — Roster integrity (ROSTER_AUDIT.md 4.3, Decision K)
-- ============================================================================
--
-- 1. ShiftSwapRequest.target_shift_id: ON DELETE SET NULL.
--    It was the one FK to Shift with no ON DELETE action, so a shift that
--    someone had offered in a swap could not be deleted at all: single delete
--    returned a raw FK error, bulk delete failed the whole batch, and roster
--    delete failed half-way (live: 3 shifts affected). The new code cancels
--    open swap requests that target a shift before deleting it
--    (lib/roster-guards.ts releaseSwapTargets); this FK is the backstop.
--
-- 2. CHECK (end_time > start_time) on Shift.
--    Roster duplicate and copy-shifts used to write overnight shifts with the
--    end on the start date (ROSTER_AUDIT.md 2.1). The routes now refuse or
--    carry the span correctly; the database refuses it too.
--
-- 3. CHECK (end_date >= start_date) on Roster.
--
-- Both CHECKs are added NOT VALID (no table scan, no lock beyond the brief
-- ALTER) and then VALIDATEd. Live data had ZERO violations on 2026-09-28:
--
--     SELECT count(*) FROM "Shift"  WHERE end_time <= start_time;  -- 0
--     SELECT count(*) FROM "Roster" WHERE end_date <  start_date;  -- 0
--
-- Re-run those two queries before applying. If either is non-zero, apply the
-- file WITHOUT the two VALIDATE statements (the constraints still guard every
-- new write while NOT VALID), fix the rows, then VALIDATE.
--
-- SAFE FOR THE CODE ALREADY DEPLOYED (the live site still runs the old
-- routes):
--   - SET NULL only changes a delete that FAILS today into one that succeeds.
--     No old code path relies on that failure.
--   - The CHECKs only reject rows that are already corrupt. The one old path
--     that could write such a row (duplicate / copy-shifts of an overnight
--     shift) will get an error for that insert instead of silently storing an
--     end-before-start shift — the right failure, and the reason for the
--     constraint. Old roster PUT could store end < start; it now errors too.
--
-- Idempotent: every step checks what is already there.
-- ============================================================================

BEGIN;

-- ── 1. Swap target FK ──────────────────────────────────────────────────────
ALTER TABLE "ShiftSwapRequest"
    DROP CONSTRAINT IF EXISTS shiftswaprequest_target_shift_id_fkey;

ALTER TABLE "ShiftSwapRequest"
    ADD CONSTRAINT shiftswaprequest_target_shift_id_fkey
    FOREIGN KEY (target_shift_id) REFERENCES "Shift"(shift_id)
    ON DELETE SET NULL;

-- ── 2. Shift: end after start ──────────────────────────────────────────────
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'shift_end_after_start' AND conrelid = '"Shift"'::regclass
    ) THEN
        ALTER TABLE "Shift"
            ADD CONSTRAINT shift_end_after_start CHECK (end_time > start_time) NOT VALID;
    END IF;
END $$;

-- ── 3. Roster: end on or after start ───────────────────────────────────────
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'roster_end_not_before_start' AND conrelid = '"Roster"'::regclass
    ) THEN
        ALTER TABLE "Roster"
            ADD CONSTRAINT roster_end_not_before_start CHECK (end_date >= start_date) NOT VALID;
    END IF;
END $$;

COMMIT;

-- Validate outside the transaction above so a violation leaves the NOT VALID
-- constraints in place (still guarding new writes) instead of rolling them
-- back. Both counts were 0 on 2026-09-28 — see the header.
ALTER TABLE "Shift"  VALIDATE CONSTRAINT shift_end_after_start;
ALTER TABLE "Roster" VALIDATE CONSTRAINT roster_end_not_before_start;
