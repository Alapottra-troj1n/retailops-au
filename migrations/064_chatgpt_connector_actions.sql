-- ============================================================================
-- 064 — ChatGPT connector, Phase 2: changes, confirmed first
-- ============================================================================
--
-- ChatGPT can now make the same changes as the WhatsApp assistant, in areas
-- the owner set to Add & edit (or Full access for deletes). Always two steps:
--
--   1. a change tool (add_shift, decide_leave_request, ...) PREPARES the
--      change: checks it, stores it here, and returns the exact sentence for
--      the owner to confirm. Nothing in the business changes.
--   2. confirm_change(action_id) runs it, after the owner says yes, through the
--      same rule functions the app's routes use, and writes an AuditLog row.
--
--   "McpPendingAction"   one row per prepared change: pending → confirmed
--                        (claimed once) → done | failed, or cancelled /
--                        expired (10 minutes). Kept as the record.
--
-- RLS on, no policies: service role only.
--
-- Additive and idempotent. Rollback:
--   DROP TABLE IF EXISTS "McpPendingAction";
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS "McpPendingAction" (
    action_id      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id    uuid        NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    user_id        uuid        NOT NULL,
    connection_id  uuid        NOT NULL REFERENCES "McpConnection"(connection_id) ON DELETE CASCADE,
    action         text        NOT NULL,
    args           jsonb       NOT NULL DEFAULT '{}'::jsonb,
    summary        text        NOT NULL,
    status         text        NOT NULL DEFAULT 'pending'
                               CHECK (status IN ('pending', 'confirmed', 'done', 'failed', 'cancelled', 'expired')),
    result         jsonb       NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    expires_at     timestamptz NOT NULL,
    decided_at     timestamptz NULL
);

CREATE INDEX IF NOT EXISTS mcp_pending_action_connection_idx
    ON "McpPendingAction" (connection_id, status);
CREATE INDEX IF NOT EXISTS mcp_pending_action_business_idx
    ON "McpPendingAction" (business_id, created_at DESC);

ALTER TABLE "McpPendingAction" ENABLE ROW LEVEL SECURITY;

COMMIT;
