-- ============================================================================
-- 059 — WhatsApp assistant: which modules the owner lets it read
-- ============================================================================
--
-- The assistant is owners only (2026-11-10). The owner now also chooses what
-- it may look up: roster, attendance, leave, approvals, tasks, orders, sales.
--
--   whatsapp_modules  { "<module>": false, ... }  — a module is ON unless it
--                     is explicitly false, so '{}' means everything on and a
--                     module added later starts on. See lib/whatsapp/access.ts.
--
-- Read on every WhatsApp message, so a change applies to the next question.
-- The app treats a database without this column as "everything on".
--
-- Additive and idempotent. Rollback:
--   ALTER TABLE "Business" DROP COLUMN IF EXISTS whatsapp_modules;
-- ============================================================================

ALTER TABLE "Business"
    ADD COLUMN IF NOT EXISTS whatsapp_modules jsonb NOT NULL DEFAULT '{}'::jsonb;
