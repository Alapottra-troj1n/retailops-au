-- ============================================================================
-- 063 — ChatGPT connector (MCP server + OAuth), Phase 1: look-ups only
-- ============================================================================
--
-- The owner can connect their own ChatGPT account to the app. ChatGPT talks to
-- /api/mcp (Model Context Protocol) with an OAuth access token the owner
-- granted on /oauth/authorize. What it may see is the SAME per-module access
-- level the owner sets for the WhatsApp assistant (Business.whatsapp_modules,
-- migrations 059/060); this migration adds only ChatGPT's own on/off switch.
--
--   Business.chatgpt_enabled   the owner's switch. Off by default. Off stops
--                              every tool call at once, whatever tokens exist.
--
--   "McpOAuthClient"           OAuth clients from dynamic client registration
--                              (RFC 7591). ChatGPT registers itself here.
--
--   "McpOAuthCode"             one-time authorization codes (5 minutes, PKCE
--                              S256). Stored hashed.
--
--   "McpConnection"            one row per connected ChatGPT account: who
--                              granted it, the current access + refresh token
--                              hashes (rotated on refresh), last use, and
--                              revoked_at when the owner disconnects it.
--
-- RLS on, no policies: service role only, like the WhatsApp tables (053).
--
-- Additive and idempotent. Rollback:
--   DROP TABLE IF EXISTS "McpConnection", "McpOAuthCode", "McpOAuthClient";
--   ALTER TABLE "Business" DROP COLUMN IF EXISTS chatgpt_enabled;
-- ============================================================================

BEGIN;

ALTER TABLE "Business"
    ADD COLUMN IF NOT EXISTS chatgpt_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "McpOAuthClient" (
    client_id                  text        PRIMARY KEY,
    -- Only for clients that registered as confidential; NULL for public (PKCE) clients.
    client_secret_hash         text        NULL,
    client_name                text        NOT NULL DEFAULT 'AI assistant',
    redirect_uris              text[]      NOT NULL,
    token_endpoint_auth_method text        NOT NULL DEFAULT 'none'
                                           CHECK (token_endpoint_auth_method IN ('none', 'client_secret_post', 'client_secret_basic')),
    created_at                 timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "McpOAuthCode" (
    code_hash       text        PRIMARY KEY,
    client_id       text        NOT NULL REFERENCES "McpOAuthClient"(client_id) ON DELETE CASCADE,
    business_id     uuid        NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    user_id         uuid        NOT NULL,
    redirect_uri    text        NOT NULL,
    code_challenge  text        NOT NULL,
    scope           text        NOT NULL DEFAULT 'mcp',
    resource        text        NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    expires_at      timestamptz NOT NULL,
    used_at         timestamptz NULL
);

CREATE TABLE IF NOT EXISTS "McpConnection" (
    connection_id      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id        uuid        NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    user_id            uuid        NOT NULL,
    client_id          text        NOT NULL REFERENCES "McpOAuthClient"(client_id) ON DELETE CASCADE,
    client_name        text        NOT NULL,
    scope              text        NOT NULL DEFAULT 'mcp',
    access_hash        text        NOT NULL UNIQUE,
    access_expires_at  timestamptz NOT NULL,
    refresh_hash       text        NOT NULL UNIQUE,
    refresh_expires_at timestamptz NOT NULL,
    created_at         timestamptz NOT NULL DEFAULT now(),
    last_used_at       timestamptz NULL,
    revoked_at         timestamptz NULL
);

CREATE INDEX IF NOT EXISTS mcp_connection_business_idx ON "McpConnection" (business_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS mcp_oauth_code_expires_idx  ON "McpOAuthCode" (expires_at);

ALTER TABLE "McpOAuthClient" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "McpOAuthCode"   ENABLE ROW LEVEL SECURITY;
ALTER TABLE "McpConnection"  ENABLE ROW LEVEL SECURITY;

COMMIT;
