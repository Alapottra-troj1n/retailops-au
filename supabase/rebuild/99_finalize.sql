-- ============================================================================
-- RetailOps AU — FINALIZE (runs after every file in run-order.txt)
-- ============================================================================
-- 1. Realtime: every table the app subscribes to with postgres_changes.
--    Realtime honours RLS, so each subscriber only receives rows its own
--    policies let it read. (ShiftSale was already added by 058.)
-- 2. Storage buckets the code expects. Every upload, download and signed URL
--    goes through the service-role client (lib/storage.ts), so no
--    storage.objects policies are needed. announcement-photos (066) and
--    visitor-attachments (068) are created by their migrations.
-- ============================================================================

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'AttendanceEditRequest', 'AttendanceLog', 'ChecklistTemplate', 'ChecklistTemplateItem',
    'ComplianceLogTemplate', 'DailyOrderTask', 'Employee', 'LeaveRequest', 'OrderCategory',
    'Roster', 'Shift', 'ShiftChecklistItem', 'ShiftSale', 'ShiftSwapRequest',
    'ShiftTypeTemplateDefault', 'TimeSheet', 'User', 'employee_availability', 'notifications'
  ] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;

-- Public buckets: the app stores getPublicUrl() links to these files.
INSERT INTO storage.buckets (id, name, public)
VALUES
  ('certificates',         'certificates',         true),
  ('documents',            'documents',            true),
  ('avatars',              'avatars',              true),
  ('checklist_proofs',     'checklist_proofs',     true),
  ('compliance-signature', 'compliance-signature', true)
ON CONFLICT (id) DO NOTHING;

-- Private bucket: sales dockets are served only through short-lived signed URLs.
INSERT INTO storage.buckets (id, name, public)
VALUES ('sales-dockets', 'sales-dockets', false)
ON CONFLICT (id) DO NOTHING;

-- 3. Hardening (Supabase security advisor): the rate limiter is only ever
--    called through the service-role client (lib/rate-limit.ts). 019 also
--    granted it to anon/authenticated, which let anyone burn another person's
--    login/register quota through /rest/v1/rpc/consume_rate_limit.
REVOKE EXECUTE ON FUNCTION public.consume_rate_limit(text, integer, integer) FROM anon, authenticated;
