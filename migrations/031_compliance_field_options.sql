-- 031 — Choice fields on a compliance form get somewhere to keep their choices.
--
-- THE PROBLEM
--   components/compliance/form-builder.tsx offers sixteen field types. Only one
--   of them — `grid` — has anywhere to store its configuration, in
--   ComplianceField.grid_columns_json. "Dropdown Select" could therefore be
--   PICKED in the builder and then had no options attached to it, and
--   form-runner.tsx had no branch for it either, so the employee filling in the
--   log was shown a bare text box. A dropdown with no choices is not a dropdown.
--
-- WHAT THIS ADDS
--   ComplianceField.options_json — the ordered choice list for the field types
--   that have one. A JSON array of strings:
--
--     ["Pass", "Fail", "Not applicable"]
--
--   NULL for every field type that has no choices, which is all of them today.
--   Nullable and with no default on purpose: an existing row is untouched and
--   reads back exactly as it did before this ran.
--
-- WHY NOT REUSE grid_columns_json
--   It is a jsonb column and it would physically hold the value, but the name
--   would then be a lie about half its contents, and the two shapes are
--   different — a grid column is {id, name, type}, a choice is a string. The
--   next person to read either one would have to know which field type they
--   were looking at before they could tell what the column meant.
--
-- COMPANION CHANGE
--   The `checklist` field type (tick several of the listed items) is introduced
--   alongside this column. It stores its answer the same way every other field
--   does — as text in ComplianceSubmissionValue.value_text — so it needs no
--   schema of its own beyond these options.
--
-- SAFETY
--   Additive only. One nullable column. No data is read, rewritten or moved, no
--   constraint is added to existing rows, and nothing is dropped. Reversible
--   with the DOWN block at the foot of this file.

BEGIN;

ALTER TABLE "ComplianceField"
    ADD COLUMN IF NOT EXISTS options_json jsonb;

COMMENT ON COLUMN "ComplianceField".options_json IS
    'Ordered choice list for the field types that have one (dropdown, checklist), as a JSON array of strings, e.g. ["Pass","Fail"]. NULL for every other field type.';

COMMIT;


-- ── Verification ────────────────────────────────────────────────────────────
-- Expect one row: options_json | jsonb | YES
--
--   SELECT column_name, data_type, is_nullable
--   FROM information_schema.columns
--   WHERE table_name = 'ComplianceField' AND column_name = 'options_json';
--
-- Expect 0 — nothing existing was touched:
--
--   SELECT count(*) FROM "ComplianceField" WHERE options_json IS NOT NULL;


-- ── Rollback ────────────────────────────────────────────────────────────────
-- Destroys the configured choices of every dropdown and checklist field, so
-- only run this having also reverted the application code that writes them.
--
--   BEGIN;
--   ALTER TABLE "ComplianceField" DROP COLUMN IF EXISTS options_json;
--   COMMIT;
