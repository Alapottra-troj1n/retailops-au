-- ============================================================================
-- 060 — WhatsApp assistant: access levels and confirm-before-change
-- ============================================================================
--
-- The owner now sets an ACCESS LEVEL per module (none / read / edit / write,
-- the same scale as Custom Roles) instead of 059's on/off switch, and the
-- assistant can make changes at 'edit' and above. Every change is proposed
-- first and only carried out when the owner replies YES.
--
--   Business.whatsapp_modules   values become levels. 059 stored only
--                               `false` for a switched-off module (and '{}'
--                               otherwise); false → "none", true → "read".
--                               A missing key reads as "read" in the app.
--
--   "WhatsAppPendingAction"     the one change waiting for YES, per number.
--                               Proposed by the assistant, carried out by the
--                               webhook on YES, cancelled by any other reply,
--                               dead after expires_at. Kept afterwards as a
--                               record of what was asked, confirmed and done.
--
-- RLS on, no policies: service role only, like the rest of 053.
--
-- Additive and idempotent. Rollback:
--   DROP TABLE IF EXISTS "WhatsAppPendingAction";
--   (levels in whatsapp_modules are read back as on/off by nothing; leave them)
-- ============================================================================

BEGIN;

UPDATE "Business"
SET whatsapp_modules = (
    SELECT COALESCE(jsonb_object_agg(
        key,
        CASE
            WHEN value = 'false'::jsonb THEN '"none"'::jsonb
            WHEN value = 'true'::jsonb  THEN '"read"'::jsonb
            ELSE value
        END
    ), '{}'::jsonb)
    FROM jsonb_each(whatsapp_modules)
)
WHERE whatsapp_modules <> '{}'::jsonb;

CREATE TABLE IF NOT EXISTS "WhatsAppPendingAction" (
    action_id     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id   uuid        NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    user_id       uuid        NOT NULL,
    phone         text        NOT NULL,
    -- The action name (lib/whatsapp/actions.ts) and its validated arguments.
    action        text        NOT NULL,
    args          jsonb       NOT NULL DEFAULT '{}'::jsonb,
    -- Exactly what the owner was asked to confirm.
    summary       text        NOT NULL,
    status        text        NOT NULL DEFAULT 'pending'
                              CHECK (status IN ('pending', 'confirmed', 'done', 'failed', 'cancelled', 'expired')),
    result        jsonb       NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    expires_at    timestamptz NOT NULL,
    decided_at    timestamptz NULL
);

-- At most one change waits for YES per number.
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_pending_action_one_per_phone
    ON "WhatsAppPendingAction" (phone) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS whatsapp_pending_action_business_idx
    ON "WhatsAppPendingAction" (business_id, created_at DESC);

ALTER TABLE "WhatsAppPendingAction" ENABLE ROW LEVEL SECURITY;

COMMIT;
