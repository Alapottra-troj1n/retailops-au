-- ============================================================================
-- 053 — WhatsApp assistant: linked numbers, link codes, conversation log
-- ============================================================================
--
-- One WhatsApp bot number serves every business. A person links their own
-- WhatsApp number from Profile → WhatsApp assistant: the app shows a one-time
-- code, they send "LINK <code>" to the bot, and the inbound message proves
-- they own that number. From then on the bot answers as that person, inside
-- their role and permissions. See lib/whatsapp/.
--
--   Business columns         the owner's switches (off by default).
--   "WhatsAppLink"           one row per linked person: phone ↔ user.
--   "WhatsAppLinkCode"       short-lived link codes, stored as a hash.
--   "WhatsAppMessage"        every message in and out, for the owner's review
--                            and as the assistant's short conversation memory.
--
-- RLS is enabled with NO policies: only the service role (the webhook and the
-- API routes, after their own checks) reads or writes these tables.
--
-- Additive and idempotent. Rollback:
--   DROP TABLE IF EXISTS "WhatsAppMessage";
--   DROP TABLE IF EXISTS "WhatsAppLinkCode";
--   DROP TABLE IF EXISTS "WhatsAppLink";
--   ALTER TABLE "Business" DROP COLUMN IF EXISTS whatsapp_assistant_enabled,
--     DROP COLUMN IF EXISTS whatsapp_allow_managers,
--     DROP COLUMN IF EXISTS whatsapp_allow_staff;
-- ============================================================================

BEGIN;

ALTER TABLE "Business"
    ADD COLUMN IF NOT EXISTS whatsapp_assistant_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS whatsapp_allow_managers    boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS whatsapp_allow_staff       boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS "WhatsAppLink" (
    link_id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id      uuid        NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    user_id          uuid        NOT NULL,
    employee_id      varchar     NULL,
    -- WhatsApp's wa_id: the number in international form, digits only.
    phone            text        NOT NULL CHECK (phone ~ '^[0-9]{8,15}$'),
    linked_at        timestamptz NOT NULL DEFAULT now(),
    last_message_at  timestamptz NULL,
    -- One number is one person, and one person has one number.
    CONSTRAINT whatsapp_link_phone_key UNIQUE (phone),
    CONSTRAINT whatsapp_link_user_key  UNIQUE (user_id)
);

CREATE INDEX IF NOT EXISTS whatsapp_link_business_idx ON "WhatsAppLink" (business_id);

CREATE TABLE IF NOT EXISTS "WhatsAppLinkCode" (
    code_id      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  uuid        NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    user_id      uuid        NOT NULL,
    employee_id  varchar     NULL,
    -- sha256 of the code; the code itself is never stored.
    code_hash    text        NOT NULL,
    expires_at   timestamptz NOT NULL,
    used_at      timestamptz NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS whatsapp_link_code_hash_idx ON "WhatsAppLinkCode" (code_hash) WHERE used_at IS NULL;
CREATE INDEX IF NOT EXISTS whatsapp_link_code_user_idx ON "WhatsAppLinkCode" (user_id);

CREATE TABLE IF NOT EXISTS "WhatsAppMessage" (
    message_id     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Null for a number that is not linked to anyone.
    business_id    uuid        NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    user_id        uuid        NULL,
    phone          text        NOT NULL,
    direction      text        NOT NULL CHECK (direction IN ('in', 'out')),
    -- Meta's message id. Unique so a webhook Meta delivers twice is answered once.
    wa_message_id  text        NULL,
    message_type   text        NOT NULL DEFAULT 'text',
    body           text        NULL,
    -- The tools the assistant called to answer, with their arguments.
    tool_calls     jsonb       NULL,
    model          text        NULL,
    usage          jsonb       NULL,
    error          text        NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT whatsapp_message_wa_id_key UNIQUE (wa_message_id)
);

CREATE INDEX IF NOT EXISTS whatsapp_message_phone_created_idx ON "WhatsAppMessage" (phone, created_at DESC);
CREATE INDEX IF NOT EXISTS whatsapp_message_business_created_idx ON "WhatsAppMessage" (business_id, created_at DESC);

ALTER TABLE "WhatsAppLink"     ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WhatsAppLinkCode" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WhatsAppMessage"  ENABLE ROW LEVEL SECURITY;

COMMIT;
