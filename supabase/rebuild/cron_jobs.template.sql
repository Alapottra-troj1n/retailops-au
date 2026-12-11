-- ============================================================================
-- RetailOps AU — scheduled jobs (pg_cron → the deployed app)   NOT YET APPLIED
-- ============================================================================
-- The app's background work lives in /api/cron/* and is triggered by pg_cron
-- calling the deployed URL with the CRON_SECRET (lib/cron-auth.ts fails closed
-- without it). Run this ONCE, after the app is deployed:
--
--   1. Replace https://YOUR-DEPLOYMENT.example with the production URL.
--   2. Replace <CRON_SECRET> with the same value as CRON_SECRET in the app's
--      environment. It is stored in Supabase Vault, so it never appears in
--      cron.job.command (the old jobs embedded it in plain text).
--   3. Run in the SQL editor. Re-running is safe: cron.schedule with an
--      existing job name replaces that job.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

SELECT vault.create_secret('<CRON_SECRET>', 'retailops_cron_secret', 'Bearer token for /api/cron/*');
SELECT vault.create_secret('https://YOUR-DEPLOYMENT.example', 'retailops_app_url', 'Base URL the cron jobs call');

CREATE OR REPLACE FUNCTION public.call_app_cron(p_path text, p_method text DEFAULT 'POST')
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_url    text := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'retailops_app_url');
  v_secret text := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'retailops_cron_secret');
  v_headers jsonb := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret);
BEGIN
  IF p_method = 'GET' THEN
    RETURN net.http_get(url := v_url || p_path, headers := v_headers, timeout_milliseconds := 55000);
  END IF;
  RETURN net.http_post(url := v_url || p_path, body := '{}'::jsonb, headers := v_headers, timeout_milliseconds := 55000);
END;
$$;
REVOKE ALL ON FUNCTION public.call_app_cron(text, text) FROM PUBLIC, anon, authenticated;

-- Shift / task / sales reminders and scheduled staff messages (045, 049).
SELECT cron.schedule('shift-reminders',       '*/5 * * * *',  $$SELECT public.call_app_cron('/api/cron/shift-reminders')$$);
-- Each business decides in its own timezone whether a tick is its run.
SELECT cron.schedule('generate-timesheets',   '*/15 * * * *', $$SELECT public.call_app_cron('/api/cron/generate-timesheets', 'GET')$$);
-- Order cut-offs falling in the next 30 minutes.
SELECT cron.schedule('order-cutoff-reminder', '*/30 * * * *', $$SELECT public.call_app_cron('/api/cron/order-cutoff-reminder')$$);
-- Overdue compliance logs; the route looks back 2 hours.
SELECT cron.schedule('compliance-overdue',    '5 * * * *',    $$SELECT public.call_app_cron('/api/cron/compliance-overdue')$$);
-- 03:00 / 03:30 Sydney (17:00 / 17:30 UTC in AEST).
SELECT cron.schedule('sync-holidays',         '0 17 * * *',   $$SELECT public.call_app_cron('/api/cron/sync-holidays', 'GET')$$);
SELECT cron.schedule('daily-image-cleanup',   '30 17 * * *',  $$SELECT public.call_app_cron('/api/cron/cleanup-proofs')$$);

-- Verify:
--   SELECT jobname, schedule, active FROM cron.job ORDER BY jobname;
--   SELECT status_code, created FROM net._http_response ORDER BY created DESC LIMIT 10;
