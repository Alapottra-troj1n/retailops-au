-- ============================================================================
-- 050 — Training & SOP Hub (mini LMS)
-- ============================================================================
--
-- Built to igatraing.pdf ("Training & SOP Hub Requirements", v1.0). Casual
-- staff learn store processes — shelf tickets, Uber Eats, closing — from short
-- videos, Google Docs and checklists. The app stores ONLY metadata, links,
-- assignments and completions. Videos and documents stay on YouTube / Google
-- Drive (PDF §9, AC10); nothing heavy is uploaded here.
--
--   "TrainingCategory"    POS, Ordering, Reports, ... (seeded per business on
--                         first use by lib/training-engine.ts).
--   "TrainingItem"        the library: title, category, content type, source,
--                         link, short steps, roles it is for, active flag.
--   "TrainingPack"        a named group of items (e.g. New Cashier Onboarding).
--   "TrainingPackItem"    which items are in which pack, in order.
--   "TrainingAssignment"  one row per person per item: assigned / due /
--                         completed, and the optional manager sign-off.
--
-- "Role" (PDF §5.1) maps onto the app's existing roles: the built-in Manager /
-- Supervisor / Employee plus any custom role ("Cashier", "Delivery Picker").
-- An item or pack with no roles is for everyone.
--
-- Overdue is not stored — it is due_date < today AND not completed (PDF §15).
--
-- RLS follows 044/045: owners/managers manage their business's rows; anyone
-- may read their own assignments and the items assigned to them. The API
-- routes do every write with the admin client after their own checks.
--
-- Additive and idempotent. Rollback:
--   DROP TABLE IF EXISTS "TrainingAssignment", "TrainingPackItem",
--     "TrainingPack", "TrainingItem", "TrainingCategory";
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS "TrainingCategory" (
    category_id  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  uuid        NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    name         varchar(60) NOT NULL CHECK (length(btrim(name)) > 0),
    sort_order   integer     NOT NULL DEFAULT 0,
    created_at   timestamptz NOT NULL DEFAULT now()
);

-- Plain columns (not lower(name)) so the seed's ON CONFLICT can target it; the
-- API rejects a case-only duplicate before it gets here.
CREATE UNIQUE INDEX IF NOT EXISTS training_category_business_name_uq
    ON "TrainingCategory" (business_id, name);

CREATE TABLE IF NOT EXISTS "TrainingItem" (
    item_id           uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id       uuid         NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    title             varchar(150) NOT NULL CHECK (length(btrim(title)) > 0),
    category_id       uuid         NULL REFERENCES "TrainingCategory"(category_id) ON DELETE SET NULL,
    content_type      text         NOT NULL
                                   CHECK (content_type IN ('video', 'google_doc', 'pdf', 'checklist', 'quick_guide', 'external_link')),
    source            text         NOT NULL DEFAULT 'other'
                                   CHECK (source IN ('youtube', 'google_drive', 'internal_app', 'supplier_portal', 'other')),
    -- External link only. Null for an in-app checklist / quick guide.
    url               text         NULL CHECK (url IS NULL OR (url ~* '^https://' AND length(url) <= 2000)),
    description       text         NULL CHECK (description IS NULL OR length(description) <= 1000),
    -- Short steps or manager notes; for a checklist, one line per tick box.
    steps             text         NULL CHECK (steps IS NULL OR length(steps) <= 5000),
    roles             text[]       NOT NULL DEFAULT '{}',   -- 'manager' | 'supervisor' | 'employee'
    custom_role_ids   uuid[]       NOT NULL DEFAULT '{}',
    estimated_minutes integer      NULL CHECK (estimated_minutes IS NULL OR estimated_minutes BETWEEN 1 AND 600),
    version           varchar(20)  NULL,
    requires_signoff  boolean      NOT NULL DEFAULT false,
    is_active         boolean      NOT NULL DEFAULT true,
    created_by        uuid         NULL,
    created_at        timestamptz  NOT NULL DEFAULT now(),
    updated_at        timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS training_item_business_idx ON "TrainingItem" (business_id, is_active);

CREATE TABLE IF NOT EXISTS "TrainingPack" (
    pack_id          uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id      uuid         NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    name             varchar(120) NOT NULL CHECK (length(btrim(name)) > 0),
    description      text         NULL CHECK (description IS NULL OR length(description) <= 1000),
    roles            text[]       NOT NULL DEFAULT '{}',
    custom_role_ids  uuid[]       NOT NULL DEFAULT '{}',
    is_active        boolean      NOT NULL DEFAULT true,
    created_by       uuid         NULL,
    created_at       timestamptz  NOT NULL DEFAULT now(),
    updated_at       timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS training_pack_business_idx ON "TrainingPack" (business_id);

CREATE TABLE IF NOT EXISTS "TrainingPackItem" (
    pack_id     uuid    NOT NULL REFERENCES "TrainingPack"(pack_id) ON DELETE CASCADE,
    item_id     uuid    NOT NULL REFERENCES "TrainingItem"(item_id) ON DELETE CASCADE,
    business_id uuid    NOT NULL,
    sort_order  integer NOT NULL DEFAULT 0,
    PRIMARY KEY (pack_id, item_id)
);

CREATE TABLE IF NOT EXISTS "TrainingAssignment" (
    assignment_id  uuid              PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id    uuid              NOT NULL REFERENCES "Business"(business_id) ON DELETE CASCADE,
    item_id        uuid              NOT NULL REFERENCES "TrainingItem"(item_id) ON DELETE CASCADE,
    employee_id    character varying NOT NULL REFERENCES "Employee"(employee_id) ON DELETE CASCADE,
    pack_id        uuid              NULL REFERENCES "TrainingPack"(pack_id) ON DELETE SET NULL,
    assigned_date  date              NOT NULL DEFAULT CURRENT_DATE,
    due_date       date              NULL,
    status         text              NOT NULL DEFAULT 'not_started'
                                     CHECK (status IN ('not_started', 'completed')),
    completed_at   timestamptz       NULL,
    -- Null when the person completed a role item nobody assigned them.
    assigned_by    uuid              NULL,
    signed_off_by  uuid              NULL,
    signed_off_at  timestamptz       NULL,
    created_at     timestamptz       NOT NULL DEFAULT now(),
    CONSTRAINT training_assignment_completed_has_time
        CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
    CONSTRAINT training_assignment_signoff_pair
        CHECK ((signed_off_by IS NULL) = (signed_off_at IS NULL))
);

-- One assignment per person per item: re-assigning is a no-op, not a duplicate.
CREATE UNIQUE INDEX IF NOT EXISTS training_assignment_item_employee_uq
    ON "TrainingAssignment" (item_id, employee_id);
CREATE INDEX IF NOT EXISTS training_assignment_business_idx ON "TrainingAssignment" (business_id, employee_id);

-- ── RLS ─────────────────────────────────────────────────────────────────────
ALTER TABLE "TrainingCategory"   ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TrainingItem"       ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TrainingPack"       ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TrainingPackItem"   ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TrainingAssignment" ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    t text;
BEGIN
    -- Categories, packs and pack items: owners/managers only.
    FOREACH t IN ARRAY ARRAY['TrainingCategory', 'TrainingPack', 'TrainingPackItem'] LOOP
        EXECUTE format('DROP POLICY IF EXISTS "%1$s admin" ON public.%1$I', t);
        EXECUTE format(
            'CREATE POLICY "%1$s admin" ON public.%1$I FOR ALL TO authenticated
               USING (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()))
               WITH CHECK (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()))',
            t);
    END LOOP;
END $$;

-- Items: owners/managers manage; anyone reads an item assigned to them.
DROP POLICY IF EXISTS "TrainingItem select" ON public."TrainingItem";
DROP POLICY IF EXISTS "TrainingItem write"  ON public."TrainingItem";

CREATE POLICY "TrainingItem select" ON public."TrainingItem"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND (
        (SELECT public.rls_is_admin())
     OR EXISTS (
          SELECT 1 FROM public."TrainingAssignment" a
          WHERE a.item_id = "TrainingItem".item_id
            AND a.employee_id = (SELECT public.rls_employee_id())
        )
  )
);

CREATE POLICY "TrainingItem write" ON public."TrainingItem"
FOR ALL TO authenticated
USING (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()))
WITH CHECK (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()));

-- Assignments: owners/managers manage; anyone reads their own.
DROP POLICY IF EXISTS "TrainingAssignment select" ON public."TrainingAssignment";
DROP POLICY IF EXISTS "TrainingAssignment write"  ON public."TrainingAssignment";

CREATE POLICY "TrainingAssignment select" ON public."TrainingAssignment"
FOR SELECT TO authenticated
USING (
  business_id = (SELECT public.rls_business_id())
  AND ((SELECT public.rls_is_admin()) OR employee_id = (SELECT public.rls_employee_id()))
);

CREATE POLICY "TrainingAssignment write" ON public."TrainingAssignment"
FOR ALL TO authenticated
USING (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()))
WITH CHECK (business_id = (SELECT public.rls_business_id()) AND (SELECT public.rls_is_admin()));

REVOKE TRUNCATE, TRIGGER, REFERENCES ON
    public."TrainingCategory", public."TrainingItem", public."TrainingPack",
    public."TrainingPackItem", public."TrainingAssignment"
FROM anon, authenticated;

COMMIT;
