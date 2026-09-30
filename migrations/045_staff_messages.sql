-- ============================================================================
-- 045 — Staff messages: owner/manager reminders, instructions and warnings
-- ============================================================================
--
-- Owners and managers send a message to all staff, to chosen roles (built-in
-- and custom), or to chosen people. A message is a Reminder, an Instruction or a
-- Warning; it can go out now or at a scheduled time, and it can require each
-- recipient to acknowledge it. The sender sees who has read and who has
-- acknowledged.
--
--   "StaffMessage"           one row per message (who sent it, what, to whom,
--                            when, status).
--   "StaffMessageRecipient"  one row per person it went to, with read_at and
--                            acknowledged_at.
--
-- Delivery reuses the notifications table + web push (type STAFF_MESSAGE,
-- entity_id = message_id). Scheduled messages are sent by the existing 5-minute
-- shift-reminders cron (lib/staff-messages.ts dispatchDueMessages), so no new
-- pg_cron job is needed.
--
-- RLS follows migration 044: owners/managers manage their business's messages;
-- anyone may read a message addressed to them and mark their own receipt.
-- The API routes do the writes with the admin client after their own checks.
--
-- Additive and idempotent. Rollback:
--   DROP TABLE IF EXISTS "StaffMessageRecipient";
--   DROP TABLE IF EXISTS "StaffMessage";
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS "StaffMessage" (
    message_id      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id     uuid        NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    sender_user_id  uuid        NULL,
    kind            text        NOT NULL CHECK (kind IN ('reminder', 'instruction', 'warning')),
    title           varchar(120) NOT NULL CHECK (length(btrim(title)) > 0),
    body            text        NOT NULL CHECK (length(btrim(body)) > 0 AND length(body) <= 4000),
    -- { "type": "all" | "roles" | "people", "roles": [...], "custom_role_ids": [...], "employee_ids": [...] }
    audience        jsonb       NOT NULL,
    requires_ack    boolean     NOT NULL DEFAULT false,
    send_at         timestamptz NULL,          -- null = sent immediately
    status          text        NOT NULL DEFAULT 'sent'
                                CHECK (status IN ('scheduled', 'sending', 'sent', 'cancelled', 'failed')),
    sent_at         timestamptz NULL,
    recipient_count integer     NOT NULL DEFAULT 0,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS staff_message_business_created_idx ON "StaffMessage" (business_id, created_at DESC);
CREATE INDEX IF NOT EXISTS staff_message_due_idx ON "StaffMessage" (send_at) WHERE status = 'scheduled';

CREATE TABLE IF NOT EXISTS "StaffMessageRecipient" (
    message_id      uuid        NOT NULL REFERENCES "StaffMessage"(message_id) ON DELETE CASCADE,
    business_id     uuid        NOT NULL,
    user_id         uuid        NOT NULL,
    employee_id     varchar     NULL,
    read_at         timestamptz NULL,
    acknowledged_at timestamptz NULL,
    PRIMARY KEY (message_id, user_id)
);

CREATE INDEX IF NOT EXISTS staff_message_recipient_user_idx ON "StaffMessageRecipient" (user_id, message_id);

ALTER TABLE "StaffMessage" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "StaffMessageRecipient" ENABLE ROW LEVEL SECURITY;

-- ── StaffMessage ────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "StaffMessage select" ON public."StaffMessage";
DROP POLICY IF EXISTS "StaffMessage insert" ON public."StaffMessage";
DROP POLICY IF EXISTS "StaffMessage update" ON public."StaffMessage";
DROP POLICY IF EXISTS "StaffMessage delete" ON public."StaffMessage";

CREATE POLICY "StaffMessage select" ON public."StaffMessage"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR EXISTS (
          SELECT 1 FROM public."StaffMessageRecipient" r
          WHERE r.message_id = "StaffMessage".message_id
            AND r.user_id = (SELECT auth.uid())
        )
  )
);

CREATE POLICY "StaffMessage insert" ON public."StaffMessage"
FOR INSERT TO authenticated
WITH CHECK (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()));

CREATE POLICY "StaffMessage update" ON public."StaffMessage"
FOR UPDATE TO authenticated
USING (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()))
WITH CHECK (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()));

CREATE POLICY "StaffMessage delete" ON public."StaffMessage"
FOR DELETE TO authenticated
USING (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()));

-- ── StaffMessageRecipient ───────────────────────────────────────────────────
DROP POLICY IF EXISTS "StaffMessageRecipient select" ON public."StaffMessageRecipient";
DROP POLICY IF EXISTS "StaffMessageRecipient insert" ON public."StaffMessageRecipient";
DROP POLICY IF EXISTS "StaffMessageRecipient update" ON public."StaffMessageRecipient";
DROP POLICY IF EXISTS "StaffMessageRecipient delete" ON public."StaffMessageRecipient";

CREATE POLICY "StaffMessageRecipient select" ON public."StaffMessageRecipient"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR user_id = (SELECT auth.uid()))
);

CREATE POLICY "StaffMessageRecipient insert" ON public."StaffMessageRecipient"
FOR INSERT TO authenticated
WITH CHECK (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()));

-- A recipient may mark their own receipt (read / acknowledged).
CREATE POLICY "StaffMessageRecipient update" ON public."StaffMessageRecipient"
FOR UPDATE TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR user_id = (SELECT auth.uid()))
)
WITH CHECK (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR user_id = (SELECT auth.uid()))
);

CREATE POLICY "StaffMessageRecipient delete" ON public."StaffMessageRecipient"
FOR DELETE TO authenticated
USING (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()));

REVOKE TRUNCATE, TRIGGER, REFERENCES ON public."StaffMessage", public."StaffMessageRecipient" FROM anon, authenticated;

COMMIT;
