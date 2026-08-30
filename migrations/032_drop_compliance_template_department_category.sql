-- 032 — A compliance template no longer carries a department or a category.
--
-- WHY
--   Both were fixed, hard-coded pick-lists that never described this product's
--   users. `department` offered Bakery / Deli / Fresh Produce / Meat / Front End
--   / Back of House, and `category` offered Food Safety / WHS / Quality Checks /
--   Calibration / Cleaning Log. Neither list was editable by the business, so a
--   venue that is not a supermarket picked whichever was least wrong and the
--   value carried no meaning afterwards. Every template in the database sat on
--   the two defaults or close to them.
--
--   They were requested to be removed from the template builder, and a column
--   that nothing writes and nothing means is worse kept than dropped.
--
-- WHAT ELSE CHANGED WITH IT
--   Dropping the columns removes two features that read them, and that is the
--   real cost of this migration rather than the seven rows of data:
--
--     • Compliance → Reports lost its "Department" and "Category" filters, and
--       the "Dept / Category" table column. The CSV export lost those two
--       columns.
--     • Compliance → Approvals lost the coloured category badge on each queue
--       row; the review header now reads a fixed "Compliance Log".
--     • The templates list lost its two metadata chips.
--
--   Filtering a report by template still works, and that is the filter that
--   actually identifies a log.
--
-- IRREVERSIBLE
--   Unlike 031 this destroys data. The values held at the time of writing were:
--
--     asfsadf                  Deli  / Work Health & Safety
--     Cool Room Check TEST     Deli  / Food Safety
--     cool room temp check     Deli  / Food Safety      (archived)
--     Fridge Temparature Check Deli  / Scale & Calibration
--     Mangso                   Meat  / Food Safety
--     Meat fridge              Meat  / Food Safety
--     Temparature Log          Deli  / Food Safety
--
--   Recreating the columns is trivial; recovering those values is not. They are
--   recorded above so this is at least reversible by hand.

BEGIN;

ALTER TABLE "ComplianceLogTemplate"
    DROP COLUMN IF EXISTS department,
    DROP COLUMN IF EXISTS category;

COMMIT;


-- ── Verification ────────────────────────────────────────────────────────────
-- Expect 0 rows:
--
--   SELECT column_name
--   FROM information_schema.columns
--   WHERE table_name = 'ComplianceLogTemplate'
--     AND column_name IN ('department', 'category');
--
-- NOTE: ChecklistTemplate.category is a DIFFERENT column and is load-bearing —
-- it drives the scheduling rules ('ordering', 'morning', 'weekly', …) in
-- lib/checklist-engine.ts. It is not touched here.


-- ── Rollback ────────────────────────────────────────────────────────────────
-- Restores the columns empty. The application code that read them is gone, so
-- revert that too before this is of any use.
--
--   BEGIN;
--   ALTER TABLE "ComplianceLogTemplate"
--       ADD COLUMN IF NOT EXISTS department varchar,
--       ADD COLUMN IF NOT EXISTS category   varchar;
--   COMMIT;
