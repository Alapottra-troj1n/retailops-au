-- 033 — A compliance template no longer declares its own frequency or shift.
--
-- WHY
--   Both were inert. Traced end to end, `frequency` had exactly five references
--   — builder state, save payload, INSERT, UPDATE, and a text chip on the
--   templates list — and not one of them changed behaviour. `shift_type` had a
--   filter on GET /api/compliance-templates (?shift_type=) that no caller ever
--   passed; the three callers pass is_active or show_archived.
--
--   Worse than unused, they read as enforced. "Fridge Temparature Check" was
--   set to twice_daily and nothing made it appear twice; three templates were
--   set to shift_type 'morning' and appeared on evening shifts just the same.
--   A false assurance on the screen is the one thing a compliance record must
--   not carry.
--
-- WHERE SCHEDULING ACTUALLY LIVES
--   In the CHECKLIST template, not here. lib/checklist-engine.ts reads
--   ChecklistTemplate.category ('weekly' | 'fortnightly' | 'monthly' |
--   'ordering') together with selected_categories[0] as the target day, and
--   ShiftTypeTemplateDefault maps a checklist template to a shift type. A
--   compliance form reaches a shift because a ChecklistTemplateItem carries
--   item_type='compliance_log' and a compliance_template_id, and it rides that
--   checklist's schedule. These two columns were a second, disconnected copy of
--   an idea Task Management already owns.
--
--   The requirements' §10 conditional visibility and §11 overdue alerting were
--   to be backed by a ComplianceSchedule entity. That table was never created.
--   Building it later is unaffected by this migration — it would be designed
--   fresh rather than inheriting two columns nothing reads.
--
-- IRREVERSIBLE, BUT THERE IS ALMOST NOTHING TO LOSE
--   Values held across all four businesses at the time of writing:
--
--     frequency    daily × 6, twice_daily × 1   (daily is the column default)
--     shift_type   any × 4,   morning × 3       (any is the column default)
--
--   'Fridge Temparature Check' (Genesis Prime) is the only twice_daily row.
--
-- NOT TOUCHED BY THIS MIGRATION
--   days_of_week, effective_date and expiry_date are equally unread, but they
--   were not in scope of the request and are left in place. days_of_week is now
--   fully orphaned — it only ever qualified frequency — so it is the obvious
--   next thing to drop.
--
--   ChecklistTemplate.category is a DIFFERENT column and is load-bearing. It is
--   not touched here.

BEGIN;

ALTER TABLE "ComplianceLogTemplate"
    DROP COLUMN IF EXISTS frequency,
    DROP COLUMN IF EXISTS shift_type;

COMMIT;


-- ── Verification ────────────────────────────────────────────────────────────
-- Expect 0 rows:
--
--   SELECT column_name
--   FROM information_schema.columns
--   WHERE table_name = 'ComplianceLogTemplate'
--     AND column_name IN ('frequency', 'shift_type');


-- ── Rollback ────────────────────────────────────────────────────────────────
-- Restores both columns at their original defaults, so every existing row comes
-- back as daily / any. The one twice_daily row would need re-entering by hand.
--
--   BEGIN;
--   ALTER TABLE "ComplianceLogTemplate"
--       ADD COLUMN IF NOT EXISTS frequency  varchar DEFAULT 'daily',
--       ADD COLUMN IF NOT EXISTS shift_type varchar DEFAULT 'any';
--   COMMIT;
