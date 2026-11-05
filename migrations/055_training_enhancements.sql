-- ============================================================================
-- 055 — Training & SOP Hub: the PDF's "Future Enhancements" (§13)
-- ============================================================================
--
-- Builds on 050. Every change is additive and idempotent; nothing existing is
-- altered or dropped. Until it is run, training pages still load (reads select
-- `*` and treat a missing column as its default) and staff can still complete
-- training, but saving an item or pack and the reminder cron need it.
--
--   Quiz              TrainingItem.quiz (questions, options, the right answer)
--                     and quiz_pass_percent. The right answers never leave the
--                     server; staff must pass before they can complete.
--                     TrainingAssignment.quiz_score / quiz_attempts.
--
--   Refreshers        TrainingItem.retrain_months (1, 3, 6, 12 or 24). A
--                     completion runs out that many months later and the item
--                     is due again. Worked out, like overdue — never stored.
--
--   Sensitive         TrainingItem.is_sensitive. Only the roles chosen (never
--                     "everyone") and people it is assigned to can see it; the
--                     link is hidden from supervisors' library view, and every
--                     opening is written to AuditLog. (PDF §10.)
--
--   Auto-assign       TrainingPack.auto_assign / auto_due_days. Everyone in the
--                     pack's roles gets it, including people who join later.
--                     TrainingPackEnrolment remembers who has had it, so
--                     un-assigning someone is not undone by the next sync.
--
--   History           TrainingCompletion: one row per completion, so a
--                     refresher keeps the earlier proof of training.
--
--   Notifications     TrainingAssignment.overdue_notified_at / refresher_notified_at
--                     stop the reminder cron telling anyone twice.
--
-- Rollback:
--   DROP TABLE IF EXISTS "TrainingCompletion", "TrainingPackEnrolment";
--   ALTER TABLE "TrainingAssignment" DROP COLUMN IF EXISTS quiz_score,
--     DROP COLUMN IF EXISTS quiz_attempts, DROP COLUMN IF EXISTS overdue_notified_at,
--     DROP COLUMN IF EXISTS refresher_notified_at;
--   ALTER TABLE "TrainingPack" DROP COLUMN IF EXISTS auto_assign, DROP COLUMN IF EXISTS auto_due_days;
--   ALTER TABLE "TrainingItem" DROP COLUMN IF EXISTS quiz, DROP COLUMN IF EXISTS quiz_pass_percent,
--     DROP COLUMN IF EXISTS retrain_months, DROP COLUMN IF EXISTS is_sensitive;
-- ============================================================================

BEGIN;

ALTER TABLE "TrainingItem"
    ADD COLUMN IF NOT EXISTS quiz              jsonb   NULL,
    ADD COLUMN IF NOT EXISTS quiz_pass_percent integer NOT NULL DEFAULT 80,
    ADD COLUMN IF NOT EXISTS retrain_months    integer NULL,
    ADD COLUMN IF NOT EXISTS is_sensitive      boolean NOT NULL DEFAULT false;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'training_item_quiz_pass_chk') THEN
        ALTER TABLE "TrainingItem" ADD CONSTRAINT training_item_quiz_pass_chk
            CHECK (quiz_pass_percent BETWEEN 1 AND 100);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'training_item_retrain_chk') THEN
        ALTER TABLE "TrainingItem" ADD CONSTRAINT training_item_retrain_chk
            CHECK (retrain_months IS NULL OR retrain_months IN (1, 3, 6, 12, 24));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'training_item_quiz_shape_chk') THEN
        ALTER TABLE "TrainingItem" ADD CONSTRAINT training_item_quiz_shape_chk
            CHECK (quiz IS NULL OR (jsonb_typeof(quiz) = 'array' AND jsonb_array_length(quiz) BETWEEN 1 AND 20));
    END IF;
END $$;

ALTER TABLE "TrainingPack"
    ADD COLUMN IF NOT EXISTS auto_assign   boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS auto_due_days integer NULL;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'training_pack_auto_due_chk') THEN
        ALTER TABLE "TrainingPack" ADD CONSTRAINT training_pack_auto_due_chk
            CHECK (auto_due_days IS NULL OR auto_due_days BETWEEN 1 AND 365);
    END IF;
END $$;

ALTER TABLE "TrainingAssignment"
    ADD COLUMN IF NOT EXISTS quiz_score            integer     NULL,
    ADD COLUMN IF NOT EXISTS quiz_attempts         integer     NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS overdue_notified_at   timestamptz NULL,
    ADD COLUMN IF NOT EXISTS refresher_notified_at timestamptz NULL;

-- Who an auto-assign pack has already been given to. A row here means "done":
-- the sync never gives the same pack to the same person again, even if a
-- manager un-assigned some of it.
CREATE TABLE IF NOT EXISTS "TrainingPackEnrolment" (
    pack_id     uuid              NOT NULL REFERENCES "TrainingPack"(pack_id) ON DELETE CASCADE,
    employee_id character varying NOT NULL REFERENCES "Employee"(employee_id) ON DELETE CASCADE,
    business_id uuid              NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    enrolled_at timestamptz       NOT NULL DEFAULT now(),
    PRIMARY KEY (pack_id, employee_id)
);

-- Every completion, kept. The assignment holds the latest; this holds them all.
CREATE TABLE IF NOT EXISTS "TrainingCompletion" (
    completion_id  uuid              PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id    uuid              NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    assignment_id  uuid              NOT NULL REFERENCES "TrainingAssignment"(assignment_id) ON DELETE CASCADE,
    item_id        uuid              NOT NULL,
    employee_id    character varying NOT NULL,
    completed_at   timestamptz       NOT NULL,
    item_version   varchar(20)       NULL,
    quiz_score     integer           NULL,
    signed_off_by  uuid              NULL,
    signed_off_at  timestamptz       NULL,
    created_at     timestamptz       NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS training_completion_assignment_idx ON "TrainingCompletion" (assignment_id, completed_at DESC);
CREATE INDEX IF NOT EXISTS training_completion_business_idx  ON "TrainingCompletion" (business_id, employee_id);

-- Backfill: the completions that already exist become the first history rows.
INSERT INTO "TrainingCompletion" (business_id, assignment_id, item_id, employee_id, completed_at, signed_off_by, signed_off_at)
SELECT a.business_id, a.assignment_id, a.item_id, a.employee_id, a.completed_at, a.signed_off_by, a.signed_off_at
FROM "TrainingAssignment" a
WHERE a.status = 'completed'
  AND a.completed_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "TrainingCompletion" c WHERE c.assignment_id = a.assignment_id);

-- ── RLS ─────────────────────────────────────────────────────────────────────
ALTER TABLE "TrainingPackEnrolment" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TrainingCompletion"    ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "TrainingPackEnrolment admin" ON public."TrainingPackEnrolment";
CREATE POLICY "TrainingPackEnrolment admin" ON public."TrainingPackEnrolment"
FOR ALL TO authenticated
USING (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()))
WITH CHECK (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()));

DROP POLICY IF EXISTS "TrainingCompletion select" ON public."TrainingCompletion";
DROP POLICY IF EXISTS "TrainingCompletion write"  ON public."TrainingCompletion";
CREATE POLICY "TrainingCompletion select" ON public."TrainingCompletion"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR employee_id = (SELECT public.rls_employee_id()))
);
CREATE POLICY "TrainingCompletion write" ON public."TrainingCompletion"
FOR ALL TO authenticated
USING (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()))
WITH CHECK (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()));

REVOKE TRUNCATE, TRIGGER, REFERENCES ON public."TrainingPackEnrolment", public."TrainingCompletion" FROM anon, authenticated;

COMMIT;
