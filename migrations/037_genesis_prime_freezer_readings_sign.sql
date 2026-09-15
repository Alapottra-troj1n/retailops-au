-- ============================================================================
-- MIGRATION 037 — Genesis Prime: freezer readings logged without a minus sign
-- ============================================================================
-- WHY
--   Until the compliance form gained a +/− switch, a phone keypad had no way
--   to enter a negative temperature, so freezer checks were logged as their
--   magnitude: "11.5" for −11.5 °C. On the reports they read as a freezer
--   running at +11.5 °C.
--
--   The owner asked for every historical reading of 8 °C or more on this
--   business's temperature fields to be made negative. A preview on
--   2026-09-15 found exactly six such readings, all on the three freezer units
--   (Frozen 1, Frozen 2, "Freezzer") of "Temperature check - Refrigeration/Hot
--   Unit" — none on hot-hold or calibration fields — so the rule is safe here.
--
--   The unit needed no data change: every numeric field on these templates is
--   already typed `temperature`, which is what renders "°C".
--
-- STATUS
--   APPLIED on 2026-09-15 through the PostgREST API with the service role,
--   at the owner's request: exactly the six rows this statement targets, each
--   re-validated against its field's configured range (all six remain
--   in range). This file is the record and a re-runnable equivalent: the
--   WHERE clause only matches readings still >= 8, so a second run is a no-op.
--
-- SCOPE
--   Business 12fb566e-3c5b-4dd3-8efb-09db2a7375e6 only.
-- ============================================================================

UPDATE "ComplianceSubmissionValue" v
SET    value_text = '-' || ltrim(trim(v.value_text), '+')
FROM   "ComplianceField" f
JOIN   "ComplianceLogTemplate" t ON t.template_id = f.template_id
WHERE  v.field_id = f.field_id
  AND  t.business_id = '12fb566e-3c5b-4dd3-8efb-09db2a7375e6'
  AND  f.field_type = 'temperature'
  AND  trim(v.value_text) ~ '^\+?\d+(\.\d+)?$'
  AND  trim(v.value_text)::numeric >= 8;

-- Verification — EXPECTED: 0 rows still at or above 8 on this business.
SELECT f.label, v.value_text
FROM   "ComplianceSubmissionValue" v
JOIN   "ComplianceField" f ON f.field_id = v.field_id
JOIN   "ComplianceLogTemplate" t ON t.template_id = f.template_id
WHERE  t.business_id = '12fb566e-3c5b-4dd3-8efb-09db2a7375e6'
  AND  f.field_type = 'temperature'
  AND  trim(v.value_text) ~ '^\+?\d+(\.\d+)?$'
  AND  trim(v.value_text)::numeric >= 8;

-- ROLLBACK (only meaningful immediately after: it flips EVERY negative
-- reading on these templates, including the three that were logged negative
-- correctly before this change — restore those three by hand if needed).
-- UPDATE "ComplianceSubmissionValue" v SET value_text = ltrim(v.value_text, '-')
-- FROM "ComplianceField" f JOIN "ComplianceLogTemplate" t ON t.template_id = f.template_id
-- WHERE v.field_id = f.field_id AND t.business_id = '12fb566e-3c5b-4dd3-8efb-09db2a7375e6'
--   AND f.field_type = 'temperature' AND trim(v.value_text) ~ '^-\d+(\.\d+)?$';
