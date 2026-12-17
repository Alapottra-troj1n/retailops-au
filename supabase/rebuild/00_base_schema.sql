-- ============================================================================
-- RetailOps AU — BASE SCHEMA (the tables that existed before migrations/001)
-- ============================================================================
-- The repo's migrations/ folder only ever ALTERed a production database whose
-- original schema was never committed. This file reconstructs that starting
-- point so the migrations can be replayed on an empty Supabase project.
--
-- Sources, in order of authority:
--   1. Facts the migrations recorded from production (constraint names, column
--      types, delete rules) — these are matched exactly, because later
--      migrations DROP/ALTER them by name.
--   2. types/database.ts.
--   3. How the application code reads and writes each table (columns, joins,
--      upsert conflict targets).
--
-- Deliberately NOT here (a later migration creates or changes them, and doing
-- it twice would diverge): OrderReport, VisitorLog, ShiftSale, CustomRole,
-- UserCustomRole, EmployeeIdSequence, RateLimit, Xero mapping tables, staff
-- messages, training, WhatsApp, ChatGPT connector tables; the tax/super/address
-- columns on Employee; paid_in_payroll_id; ShiftChecklistItem.order_category_id
-- and attach_source; the Business settings columns added from 017 onward.
--
-- Run order: this file → supabase/rebuild/run-order.txt → 99_finalize.sql
-- ============================================================================

SET check_function_bodies = false;

-- ---------------------------------------------------------------------------
-- Enums recorded from production
-- ---------------------------------------------------------------------------
-- "Rate_types": 'public Holiday' really has a space and a capital H (013, types).
DO $$ BEGIN
  CREATE TYPE public."Rate_types" AS ENUM ('weekday', 'saturday', 'sunday', 'public Holiday');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- "Employee_types" backs Employee.employment_type (010 comment).
DO $$ BEGIN
  CREATE TYPE public."Employee_types" AS ENUM ('full_time', 'part_time', 'casual', 'contract');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ---------------------------------------------------------------------------
-- RLS helper used by every pre-044 policy. Created here in its final (029)
-- shape: app_metadata first, user_metadata as a fallback, NULL on any error.
-- Must return uuid — 029 does CREATE OR REPLACE with that return type.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_user_business_id()
RETURNS uuid
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $$
DECLARE
  claims jsonb;
BEGIN
  claims := current_setting('request.jwt.claims', true)::jsonb;
  RETURN (nullif(coalesce(claims -> 'app_metadata' ->> 'business_id',
                          claims -> 'user_metadata' ->> 'business_id'), ''))::uuid;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;

-- ============================================================================
-- TENANCY AND PEOPLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."Business" (
  business_id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_name               text NOT NULL,
  abn                         text,
  state                       text,
  -- Labour-cost targets as % of sales. "theshold" is the production spelling.
  labour_threshold_min        numeric NOT NULL DEFAULT 25,
  labour_theshold_max         numeric NOT NULL DEFAULT 35,
  timezone                    text,
  notify_managers_attendance  boolean NOT NULL DEFAULT true,
  stripe_customer_id          text,
  created_at                  timestamptz NOT NULL DEFAULT now(),
  updated_at                  timestamptz,
  -- One business per ABN; register/route.ts reclaims orphans on this key.
  CONSTRAINT business_abn_key UNIQUE (abn)
);

-- Owners, managers, supervisors and custom-role users. user_id = auth.users.id.
-- Plain employees have NO row here (they live in "Employee" only).
-- role is plain text with no CHECK: 027 adds 'custom'.
CREATE TABLE IF NOT EXISTS public."User" (
  user_id           uuid PRIMARY KEY,
  business_id       uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  role              text NOT NULL DEFAULT 'manager',
  first_name        text,
  last_name         text,
  -- Added to the app without a migration (027 comment).
  can_order_liquor  boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_business_idx ON public."User"(business_id);

-- employee_id is a business-prefixed serial such as 'GPP0016' (018), so it is
-- character varying, and every column that references it is too.
-- tfn/abn are numeric here because 010 converts them to text.
CREATE TABLE IF NOT EXISTS public."Employee" (
  employee_id              character varying NOT NULL,
  business_id              uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  user_id                  uuid UNIQUE,
  first_name               text,
  last_name                text,
  phone                    text,
  email                    text,
  dob                      date,
  bank_account_name        text,
  bank_bsb                 text,
  bank_account_number      text,
  abn                      numeric,
  tfn                      numeric,
  emergency_contact_name   text,
  emergency_contact_phone  text,
  employment_type          public."Employee_types",
  role_title               text,
  pay_cycle                text CHECK (pay_cycle IS NULL OR pay_cycle IN ('weekly', 'fortnightly', 'monthly')),
  start_date               date NOT NULL DEFAULT CURRENT_DATE,
  end_date                 date,
  status                   text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'invited')),
  role                     text NOT NULL DEFAULT 'employee',
  avatar_url               text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz,
  CONSTRAINT employee_pkey PRIMARY KEY (employee_id),
  -- Production names; lib/utils/employee-id.ts maps each to a readable message.
  CONSTRAINT "Employee_email_key" UNIQUE (email),
  CONSTRAINT employee_bank_account_number_key UNIQUE (bank_account_number)
);
CREATE INDEX IF NOT EXISTS employee_business_idx ON public."Employee"(business_id);

CREATE TABLE IF NOT EXISTS public."EmployeeRateHistory" (
  rate_history_id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id                character varying NOT NULL REFERENCES public."Employee"(employee_id) ON UPDATE CASCADE ON DELETE CASCADE,
  business_id                uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  weekday_rate               numeric NOT NULL,
  saturday_multiplier        numeric NOT NULL DEFAULT 1.25,
  sunday_multiplier          numeric NOT NULL DEFAULT 1.5,
  public_holiday_multiplier  numeric DEFAULT 2.5,
  evening_rate               numeric,
  -- Hours of the day (e.g. 19 = 7pm); the engine reads them as numbers.
  evening_start_time         numeric,
  evening_end_time           numeric,
  effective_from             date NOT NULL DEFAULT CURRENT_DATE,
  effective_to               date,
  created_bv                 uuid,  -- sic: production spelling of "created_by"
  created_at                 timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS employeeratehistory_employee_idx ON public."EmployeeRateHistory"(employee_id, effective_from DESC);

CREATE TABLE IF NOT EXISTS public."Certificate" (
  certificate_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id       character varying NOT NULL REFERENCES public."Employee"(employee_id) ON UPDATE CASCADE ON DELETE CASCADE,
  certificate_type  text CHECK (certificate_type IS NULL OR certificate_type IN ('RSA', 'food_safety', 'first_aid', 'other')),
  file_url          text NOT NULL,
  issue_date        date NOT NULL,
  expiry_date       date,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS certificate_employee_idx ON public."Certificate"(employee_id);

CREATE TABLE IF NOT EXISTS public."employee_availability" (
  availability_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  employee_id      character varying NOT NULL REFERENCES public."Employee"(employee_id) ON UPDATE CASCADE ON DELETE CASCADE,
  date             date NOT NULL,
  is_available     boolean NOT NULL DEFAULT true,
  reason           text,
  available_from   time,
  available_to     time,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS employee_availability_lookup_idx ON public."employee_availability"(business_id, date);
CREATE INDEX IF NOT EXISTS employee_availability_employee_idx ON public."employee_availability"(employee_id, date);

-- ============================================================================
-- ROSTERING AND ATTENDANCE
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."Roster" (
  roster_id     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  start_date    date NOT NULL,
  end_date      date NOT NULL,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  created_by    uuid,
  published_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS roster_business_dates_idx ON public."Roster"(business_id, start_date);

-- start_time/end_time are full instants (overnight shifts end the next day).
-- shift_type is text, not an enum: 040 calls lower(shift_type).
-- The employee FK carries the lower-case production name that 042 replaces.
CREATE TABLE IF NOT EXISTS public."Shift" (
  shift_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  roster_id     uuid REFERENCES public."Roster"(roster_id) ON DELETE SET NULL,
  employee_id   character varying,
  shift_date    date NOT NULL,
  start_time    timestamptz NOT NULL,
  end_time      timestamptz NOT NULL,
  shift_type    text,
  shift_status  text NOT NULL DEFAULT 'draft' CHECK (shift_status IN ('draft', 'published')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shift_employee_id_fkey FOREIGN KEY (employee_id)
    REFERENCES public."Employee"(employee_id) ON UPDATE CASCADE ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS shift_business_date_idx ON public."Shift"(business_id, shift_date);
CREATE INDEX IF NOT EXISTS shift_employee_date_idx ON public."Shift"(employee_id, shift_date);
CREATE INDEX IF NOT EXISTS shift_roster_idx ON public."Shift"(roster_id);

-- target_shift_id FK uses the lower-case production name that 041 replaces.
CREATE TABLE IF NOT EXISTS public."ShiftSwapRequest" (
  request_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id         uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  requester_id        character varying NOT NULL REFERENCES public."Employee"(employee_id) ON UPDATE CASCADE ON DELETE CASCADE,
  shift_id            uuid NOT NULL REFERENCES public."Shift"(shift_id) ON DELETE CASCADE,
  target_employee_id  character varying REFERENCES public."Employee"(employee_id) ON UPDATE CASCADE ON DELETE SET NULL,
  target_shift_id     uuid,
  status              text NOT NULL DEFAULT 'pending_acceptance'
                      CHECK (status IN ('pending_acceptance', 'pending_approval', 'approved', 'rejected', 'cancelled', 'expired')),
  manager_id          uuid REFERENCES public."User"(user_id) ON DELETE SET NULL,
  manager_note        text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shiftswaprequest_target_shift_id_fkey FOREIGN KEY (target_shift_id)
    REFERENCES public."Shift"(shift_id)
);
CREATE INDEX IF NOT EXISTS shiftswaprequest_business_status_idx ON public."ShiftSwapRequest"(business_id, status);
CREATE INDEX IF NOT EXISTS shiftswaprequest_shift_idx ON public."ShiftSwapRequest"(shift_id);

CREATE TABLE IF NOT EXISTS public."AttendanceLog" (
  log_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  employee_id      character varying REFERENCES public."Employee"(employee_id) ON UPDATE CASCADE ON DELETE CASCADE,
  event_type       text NOT NULL CHECK (event_type IN ('CLOCK_IN', 'CLOCK_OUT', 'BREAK_START', 'BREAK_END')),
  "timestamp"      timestamptz NOT NULL DEFAULT now(),
  device_info      text,
  override_by      uuid,
  override_reason  text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz
);
CREATE INDEX IF NOT EXISTS attendancelog_business_time_idx ON public."AttendanceLog"(business_id, "timestamp" DESC);
CREATE INDEX IF NOT EXISTS attendancelog_employee_time_idx ON public."AttendanceLog"(employee_id, "timestamp" DESC);

CREATE TABLE IF NOT EXISTS public."AttendanceEditRequest" (
  request_id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id             uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  employee_id             character varying NOT NULL REFERENCES public."Employee"(employee_id) ON UPDATE CASCADE ON DELETE CASCADE,
  attendance_log_id       uuid REFERENCES public."AttendanceLog"(log_id) ON DELETE SET NULL,
  requested_actual_start  text,
  requested_actual_end    text,
  requested_break_hours   numeric,
  reason                  text,
  status                  text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  reviewed_by             uuid REFERENCES public."User"(user_id) ON DELETE SET NULL,
  reviewed_at             timestamptz,
  manager_note            text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz
);
CREATE INDEX IF NOT EXISTS attendanceeditrequest_business_status_idx ON public."AttendanceEditRequest"(business_id, status);

-- One row per employee per day (the generator upserts on employee_id,date).
-- Times of day are local wall-clock 'HH:MM:SS' values.
CREATE TABLE IF NOT EXISTS public."TimeSheet" (
  timesheet_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  employee_id     character varying NOT NULL REFERENCES public."Employee"(employee_id) ON UPDATE CASCADE ON DELETE CASCADE,
  date            date NOT NULL,
  status          text DEFAULT 'pending' CHECK (status IS NULL OR status IN ('pending', 'approved', 'rejected')),
  rate_type       public."Rate_types",
  hourly_rate     numeric NOT NULL DEFAULT 0,
  gross_pay       numeric NOT NULL DEFAULT 0,
  rostered_start  time,
  rostered_end    time,
  rostered_hours  numeric,
  actual_start    time,
  actual_end      time,
  actual_hours    numeric,
  overtime_hours  numeric,
  break_hours     numeric,
  flags           text,
  notes           text,
  approved_by     uuid,
  approved_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz,
  CONSTRAINT timesheet_employee_date_key UNIQUE (employee_id, date)
);
CREATE INDEX IF NOT EXISTS timesheet_business_date_idx ON public."TimeSheet"(business_id, date);

-- ============================================================================
-- PAYROLL, SALES, HOLIDAYS, XERO, BILLING
-- ============================================================================

-- payroll_id is character varying, NOT uuid (008: a uuid FK onto it is rejected).
CREATE TABLE IF NOT EXISTS public."Payroll" (
  payroll_id    character varying PRIMARY KEY DEFAULT (gen_random_uuid())::text,
  business_id   uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  total_gross   numeric NOT NULL DEFAULT 0,
  total_net     numeric NOT NULL DEFAULT 0,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'paid')),
  approved_by   uuid,
  approved_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payroll_business_period_idx ON public."Payroll"(business_id, period_start);

CREATE TABLE IF NOT EXISTS public."PayrollLine" (
  "PayrollLine_id"  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payroll_id        character varying NOT NULL REFERENCES public."Payroll"(payroll_id) ON DELETE CASCADE,
  employee_id       character varying REFERENCES public."Employee"(employee_id) ON UPDATE CASCADE ON DELETE SET NULL,
  gross_wages       numeric NOT NULL DEFAULT 0,
  additions         numeric NOT NULL DEFAULT 0,
  deductions        numeric NOT NULL DEFAULT 0,
  net_pay           numeric,
  hours_breakdown   jsonb,
  payment_date      date,
  payment_status    text DEFAULT 'pending' CHECK (payment_status IS NULL OR payment_status IN ('pending', 'paid', 'failed')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz
);
CREATE INDEX IF NOT EXISTS payrollline_payroll_idx ON public."PayrollLine"(payroll_id);

CREATE TABLE IF NOT EXISTS public."SalesData" (
  "Sales_id"    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  sales_date    date NOT NULL,
  total_sales   numeric NOT NULL DEFAULT 0,
  cogs          numeric NOT NULL DEFAULT 0,
  gross_profit  numeric,
  top_skus      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz,
  CONSTRAINT salesdata_business_date_key UNIQUE (business_id, sales_date)
);

CREATE TABLE IF NOT EXISTS public."PublicHoliday" (
  holiday_id   uuid NOT NULL DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  name         text NOT NULL,
  date         date NOT NULL,
  state        text NOT NULL,
  is_national  boolean NOT NULL DEFAULT false,
  year         integer NOT NULL,
  source       text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT publicholiday_pkey PRIMARY KEY (holiday_id)
  -- 015 adds publicholiday_business_date_state_unique (business_id, date, state).
);

-- OAuth tokens: read and written only through the service role (no policies).
CREATE TABLE IF NOT EXISTS public."XeroConfig" (
  config_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id       uuid NOT NULL UNIQUE REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  tenant_id         text NOT NULL,
  access_token      text NOT NULL,
  refresh_token     text NOT NULL,
  token_expires_at  timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public."XeroSync" (
  sync_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id      uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  payroll_id       character varying NOT NULL REFERENCES public."Payroll"(payroll_id) ON DELETE CASCADE,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'synced', 'failed')),
  xero_invoice_id  text,
  error_message    text,
  synced_at        timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);

-- Written by the Stripe webhook (service role); read by the owner's browser.
CREATE TABLE IF NOT EXISTS public."Subscriptions" (
  subscription_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id             uuid NOT NULL UNIQUE REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  stripe_subscription_id  text,
  status                  text,
  current_period_end      timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- LEAVE
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."LeaveType" (
  leave_type_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id     uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  name            text NOT NULL,
  is_paid         boolean NOT NULL DEFAULT true,
  accrual_rate    numeric,
  max_carry_over  numeric,
  requires_doc    boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz
);

CREATE TABLE IF NOT EXISTS public."LeaveBalance" (
  balance_id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id      character varying NOT NULL REFERENCES public."Employee"(employee_id) ON UPDATE CASCADE ON DELETE CASCADE,
  leave_type_id    uuid NOT NULL REFERENCES public."LeaveType"(leave_type_id) ON DELETE CASCADE,
  business_id      uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  accrued_hours    numeric NOT NULL DEFAULT 0,
  taken_hours      numeric NOT NULL DEFAULT 0,
  pending_hours    numeric NOT NULL DEFAULT 0,
  year             integer NOT NULL,
  last_accrual_at  timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz,
  CONSTRAINT leavebalance_unique UNIQUE (employee_id, leave_type_id, year)
);

CREATE TABLE IF NOT EXISTS public."LeaveRequest" (
  request_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id       character varying NOT NULL REFERENCES public."Employee"(employee_id) ON UPDATE CASCADE ON DELETE CASCADE,
  leave_type_id     uuid NOT NULL REFERENCES public."LeaveType"(leave_type_id) ON DELETE RESTRICT,
  business_id       uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  start_date        date NOT NULL,
  end_date          date NOT NULL,
  total_hours       numeric NOT NULL DEFAULT 0,
  reason            text,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  reviewed_by       uuid,
  reviewed_at       timestamptz,
  rejection_reason  text,
  document_url      text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz
);
CREATE INDEX IF NOT EXISTS leaverequest_business_dates_idx ON public."LeaveRequest"(business_id, start_date);
CREATE INDEX IF NOT EXISTS leaverequest_employee_idx ON public."LeaveRequest"(employee_id);

-- ============================================================================
-- SHIFT CHECKLISTS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."ChecklistTemplate" (
  template_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id          uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  name                 text NOT NULL,
  category             text NOT NULL DEFAULT 'morning',
  description          text,
  is_active            boolean NOT NULL DEFAULT true,
  sort_order           integer NOT NULL DEFAULT 0,
  selected_categories  text[],
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- item_type is text with all four values from the start (051 rewrites any
-- CHECK that mentions item_type, so it is kept in its final form).
CREATE TABLE IF NOT EXISTS public."ChecklistTemplateItem" (
  item_id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id             uuid NOT NULL REFERENCES public."ChecklistTemplate"(template_id) ON DELETE CASCADE,
  business_id             uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  task_text               text NOT NULL,
  instructions            text,
  is_required             boolean NOT NULL DEFAULT true,
  proof_image_required    boolean NOT NULL DEFAULT false,
  is_active               boolean NOT NULL DEFAULT true,
  sort_order              integer NOT NULL DEFAULT 0,
  item_type               text DEFAULT 'task',
  compliance_template_id  uuid,
  -- Existed but was never populated before 002 (production: 0 of 63).
  order_category_id       uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT checklisttemplateitem_item_type_check
    CHECK (item_type IS NULL OR item_type IN ('task', 'order', 'compliance_log', 'sales_entry'))
);
CREATE INDEX IF NOT EXISTS checklisttemplateitem_template_idx ON public."ChecklistTemplateItem"(template_id, sort_order);

CREATE TABLE IF NOT EXISTS public."ShiftTypeTemplateDefault" (
  mapping_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  shift_type   text NOT NULL,
  template_id  uuid NOT NULL REFERENCES public."ChecklistTemplate"(template_id) ON DELETE CASCADE,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shifttypetemplatedefault_unique UNIQUE (business_id, shift_type, template_id)
);

CREATE TABLE IF NOT EXISTS public."ShiftChecklistItem" (
  checklist_item_id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shift_id                  uuid NOT NULL REFERENCES public."Shift"(shift_id) ON DELETE CASCADE,
  business_id               uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  task_text                 text NOT NULL,
  instructions              text,
  is_required               boolean NOT NULL DEFAULT true,
  proof_image_required      boolean NOT NULL DEFAULT false,
  sort_order                integer NOT NULL DEFAULT 0,
  status                    text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'not_done', 'not_applicable')),
  reason                    text,
  completed_by              uuid,
  completed_at              timestamptz,
  source_template_id        uuid,
  source_item_id            uuid,
  proof_image_url           text,
  item_type                 text DEFAULT 'task',
  compliance_template_id    uuid,
  compliance_submission_id  uuid,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shiftchecklistitem_item_type_check
    CHECK (item_type IS NULL OR item_type IN ('task', 'order', 'compliance_log', 'sales_entry'))
);
CREATE INDEX IF NOT EXISTS shiftchecklistitem_shift_idx ON public."ShiftChecklistItem"(shift_id, sort_order);
CREATE INDEX IF NOT EXISTS shiftchecklistitem_business_idx ON public."ShiftChecklistItem"(business_id);

-- ============================================================================
-- ORDER GUIDE
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."OrderSupplier" (
  supplier_id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  supplier_name      text NOT NULL,
  contact_person     text,
  phone              text,
  email              text,
  portal_url         text,
  order_cutoff_time  time,
  delivery_days      text[],
  ordering_method    text,
  notes              text,
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- uq_order_category_name_business is the production name 043 replaces.
CREATE TABLE IF NOT EXISTS public."OrderCategory" (
  category_id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id              uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  category_name            text NOT NULL,
  default_supplier_id      uuid REFERENCES public."OrderSupplier"(supplier_id) ON DELETE SET NULL,
  default_ordering_method  text,
  order_days               text[],
  cutoff_time              time,
  responsible_role         text NOT NULL DEFAULT 'manager',
  is_active                boolean NOT NULL DEFAULT true,
  is_archived              boolean NOT NULL DEFAULT false,
  sort_order               integer NOT NULL DEFAULT 0,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_order_category_name_business UNIQUE (business_id, category_name)
);

CREATE TABLE IF NOT EXISTS public."OrderGuideItem" (
  item_id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id           uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  category_id           uuid NOT NULL REFERENCES public."OrderCategory"(category_id) ON DELETE CASCADE,
  supplier_id           uuid REFERENCES public."OrderSupplier"(supplier_id) ON DELETE SET NULL,
  product_name          text NOT NULL,
  product_code          text,
  is_priority           boolean NOT NULL DEFAULT false,
  min_stock_qty         numeric NOT NULL DEFAULT 0,
  max_stock_qty         numeric NOT NULL DEFAULT 0,
  default_order_qty     numeric,
  unit                  text NOT NULL DEFAULT 'each',
  order_frequency       text NOT NULL DEFAULT 'daily' CHECK (order_frequency IN ('daily', 'weekly', 'specific_days', 'manual')),
  order_days            text[],
  ordering_method       text,
  ordering_instruction  text,
  comment               text,
  is_active             boolean NOT NULL DEFAULT true,
  sort_order            integer NOT NULL DEFAULT 0,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orderguideitem_category_idx ON public."OrderGuideItem"(category_id, sort_order);

-- The app upserts on (business_id, order_date, item_id) and always writes
-- shift_id = null (lib/daily-order-actions.ts), so the legacy uniqueness is
-- kept and migration 003 (shift-scoped uniqueness) is NOT applied.
CREATE TABLE IF NOT EXISTS public."DailyOrderTask" (
  order_task_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id        uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  order_date         date NOT NULL,
  category_id        uuid NOT NULL REFERENCES public."OrderCategory"(category_id) ON DELETE CASCADE,
  item_id            uuid NOT NULL REFERENCES public."OrderGuideItem"(item_id) ON DELETE CASCADE,
  supplier_id        uuid REFERENCES public."OrderSupplier"(supplier_id) ON DELETE SET NULL,
  suggested_qty      numeric,
  current_stock_qty  numeric,
  final_qty          numeric,
  stock_status       text NOT NULL DEFAULT 'not_checked' CHECK (stock_status IN ('enough', 'low', 'out_of_stock', 'not_checked')),
  order_status       text NOT NULL DEFAULT 'pending' CHECK (order_status IN ('pending', 'ordered', 'not_required', 'issue')),
  ordered_by         uuid,
  ordered_at         timestamptz,
  comment_reason     text,
  order_reference    text,
  shift_id           uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "DailyOrderTask_shift_id_fkey" FOREIGN KEY (shift_id)
    REFERENCES public."Shift"(shift_id) ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT dailyordertask_business_date_item_key UNIQUE (business_id, order_date, item_id)
);

-- ============================================================================
-- COMPLIANCE LOGS
-- ============================================================================

CREATE TABLE IF NOT EXISTS public."ComplianceLogTemplate" (
  template_id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id                  uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  name                         text NOT NULL,
  description                  text,
  is_active                    boolean NOT NULL DEFAULT true,
  is_archived                  boolean NOT NULL DEFAULT false,
  days_of_week                 text[],
  effective_date               date NOT NULL DEFAULT CURRENT_DATE,
  expiry_date                  date,
  manager_approval_required    boolean NOT NULL DEFAULT false,
  employee_signature_required  boolean NOT NULL DEFAULT false,
  manager_signature_required   boolean NOT NULL DEFAULT false,
  photo_required               boolean NOT NULL DEFAULT false,
  corrective_action_required   boolean NOT NULL DEFAULT false,
  notification_recipients      text[],
  created_at                   timestamptz NOT NULL DEFAULT now(),
  updated_at                   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public."ComplianceField" (
  field_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id        uuid NOT NULL REFERENCES public."ComplianceLogTemplate"(template_id) ON DELETE CASCADE,
  label              text NOT NULL,
  field_type         text NOT NULL,
  instructions       text,
  is_required        boolean NOT NULL DEFAULT false,
  sort_order         integer NOT NULL DEFAULT 0,
  grid_columns_json  jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS compliancefield_template_idx ON public."ComplianceField"(template_id, sort_order);

-- Two FKs onto ComplianceField, so the app embeds through the explicit
-- "ComplianceFieldValidation_field_id_fkey" hint (default name, kept).
CREATE TABLE IF NOT EXISTS public."ComplianceFieldValidation" (
  validation_id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  field_id                uuid NOT NULL REFERENCES public."ComplianceField"(field_id) ON DELETE CASCADE,
  min_value               numeric,
  max_value               numeric,
  accepted_range_start    numeric,
  accepted_range_end      numeric,
  regex_pattern           text,
  duplicate_hours_window  numeric,
  conditional_field_id    uuid REFERENCES public."ComplianceField"(field_id) ON DELETE SET NULL,
  conditional_value       text,
  created_at              timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public."ComplianceSubmission" (
  submission_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id      uuid NOT NULL REFERENCES public."ComplianceLogTemplate"(template_id) ON DELETE CASCADE,
  shift_id         uuid REFERENCES public."Shift"(shift_id) ON DELETE SET NULL,
  user_id          uuid,
  business_id      uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  status           text NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'pending_approval', 'approved', 'rejected')),
  notes            text,
  gps_coordinates  jsonb,
  submitted_at     timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS compliancesubmission_business_time_idx ON public."ComplianceSubmission"(business_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS compliancesubmission_template_idx ON public."ComplianceSubmission"(template_id);

-- FK keeps the default name; 034 replaces it with ON DELETE RESTRICT.
CREATE TABLE IF NOT EXISTS public."ComplianceSubmissionValue" (
  value_id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id     uuid NOT NULL REFERENCES public."ComplianceSubmission"(submission_id) ON DELETE CASCADE,
  field_id          uuid NOT NULL REFERENCES public."ComplianceField"(field_id) ON DELETE CASCADE,
  row_index         integer NOT NULL DEFAULT 0,
  value_text        text,
  is_valid          boolean NOT NULL DEFAULT true,
  validation_error  text,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS compliancesubmissionvalue_submission_idx ON public."ComplianceSubmissionValue"(submission_id);

CREATE TABLE IF NOT EXISTS public."CorrectiveAction" (
  action_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id  uuid NOT NULL REFERENCES public."ComplianceSubmission"(submission_id) ON DELETE CASCADE,
  user_id        uuid,
  action_taken   text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- manager_id → "User" (056 leaves it there); the app embeds manager:User(...).
CREATE TABLE IF NOT EXISTS public."Approval" (
  approval_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id  uuid NOT NULL REFERENCES public."ComplianceSubmission"(submission_id) ON DELETE CASCADE,
  manager_id     uuid NOT NULL REFERENCES public."User"(user_id) ON DELETE CASCADE,
  status         text NOT NULL CHECK (status IN ('approved', 'rejected')),
  notes          text,
  approved_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public."DigitalSignature" (
  signature_id   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id  uuid NOT NULL REFERENCES public."ComplianceSubmission"(submission_id) ON DELETE CASCADE,
  user_id        uuid NOT NULL,
  signer_role    text NOT NULL CHECK (signer_role IN ('employee', 'manager')),
  signature_url  text NOT NULL,
  signed_at      timestamptz NOT NULL DEFAULT now()
);

-- Template version history; ComplianceSubmission.template_version (034) points here.
CREATE TABLE IF NOT EXISTS public."AuditHistory" (
  history_id    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id   uuid NOT NULL REFERENCES public."ComplianceLogTemplate"(template_id) ON DELETE CASCADE,
  version       integer NOT NULL DEFAULT 1,
  changed_by    uuid,
  changes_json  jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- AUDIT, NOTIFICATIONS
-- ============================================================================

-- record_id is text: it holds ids from many tables (uuid and varchar alike).
CREATE TABLE IF NOT EXISTS public."AuditLog" (
  audit_id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id   uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  table_name    text NOT NULL,
  record_id     text,
  action        text,
  changed_by    uuid,
  changed_at    timestamptz NOT NULL DEFAULT now(),
  before_value  jsonb,
  after_value   jsonb,
  reason        text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auditlog_business_time_idx ON public."AuditLog"(business_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS auditlog_table_record_idx ON public."AuditLog"(table_name, record_id);

CREATE TABLE IF NOT EXISTS public."notifications" (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id  uuid NOT NULL REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  user_id      uuid NOT NULL,
  actor_id     uuid,
  type         text NOT NULL,
  title        text NOT NULL,
  message      text,
  entity_id    text,
  entity_type  text,
  link_url     text,
  is_read      boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_user_created_idx ON public."notifications"(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_user_unread_idx ON public."notifications"(user_id) WHERE NOT is_read;

-- endpoint is nullable here, as it was in production; 023 tightens it.
CREATE TABLE IF NOT EXISTS public."push_subscriptions" (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL,
  subscription  jsonb NOT NULL,
  endpoint      text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT push_subscriptions_user_endpoint_unique UNIQUE (user_id, endpoint)
);

CREATE TABLE IF NOT EXISTS public."UserNotificationPreference" (
  preference_id  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  business_id    uuid REFERENCES public."Business"(business_id) ON DELETE CASCADE,
  type           text NOT NULL,
  is_enabled     boolean NOT NULL DEFAULT true,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT usernotificationpreference_user_type_key UNIQUE (user_id, type)
);

-- ============================================================================
-- ROW LEVEL SECURITY — production's pre-044 convention
-- ============================================================================
-- Every tenant table: RLS on, one FOR ALL policy named
-- "Business Isolation for <Table>" keyed on the JWT's business_id.
-- 011/030 (Employee) and 044 (Shift, Roster, … notifications) replace these
-- with narrower policies. Service-role clients bypass RLS entirely.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'Business', 'User', 'Employee', 'EmployeeRateHistory', 'employee_availability',
    'Roster', 'Shift', 'ShiftSwapRequest', 'AttendanceLog', 'AttendanceEditRequest', 'TimeSheet',
    'Payroll', 'SalesData', 'PublicHoliday', 'XeroSync',
    'LeaveType', 'LeaveBalance', 'LeaveRequest',
    'ChecklistTemplate', 'ChecklistTemplateItem', 'ShiftTypeTemplateDefault', 'ShiftChecklistItem',
    'OrderSupplier', 'OrderCategory', 'OrderGuideItem', 'DailyOrderTask',
    'ComplianceLogTemplate', 'ComplianceSubmission', 'AuditLog', 'notifications'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Business Isolation for ' || t, t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO authenticated '
      'USING (business_id = public.get_user_business_id()) '
      'WITH CHECK (business_id = public.get_user_business_id())',
      'Business Isolation for ' || t, t);
  END LOOP;
END $$;

-- Owner's own subscription row: read-only from the browser.
ALTER TABLE public."Subscriptions" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Business Isolation for Subscriptions" ON public."Subscriptions";
CREATE POLICY "Business Isolation for Subscriptions" ON public."Subscriptions"
  FOR SELECT TO authenticated USING (business_id = public.get_user_business_id());

-- Xero OAuth tokens: service role only.
ALTER TABLE public."XeroConfig" ENABLE ROW LEVEL SECURITY;

-- Child tables without their own business_id: scoped through the parent row.
ALTER TABLE public."Certificate" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Business Isolation for Certificate" ON public."Certificate";
CREATE POLICY "Business Isolation for Certificate" ON public."Certificate" FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public."Employee" e WHERE e.employee_id = "Certificate".employee_id AND e.business_id = public.get_user_business_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM public."Employee" e WHERE e.employee_id = "Certificate".employee_id AND e.business_id = public.get_user_business_id()));

ALTER TABLE public."PayrollLine" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Business Isolation for PayrollLine" ON public."PayrollLine";
CREATE POLICY "Business Isolation for PayrollLine" ON public."PayrollLine" FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public."Payroll" p WHERE p.payroll_id = "PayrollLine".payroll_id AND p.business_id = public.get_user_business_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM public."Payroll" p WHERE p.payroll_id = "PayrollLine".payroll_id AND p.business_id = public.get_user_business_id()));

ALTER TABLE public."ComplianceField" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Business Isolation for ComplianceField" ON public."ComplianceField";
CREATE POLICY "Business Isolation for ComplianceField" ON public."ComplianceField" FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public."ComplianceLogTemplate" t WHERE t.template_id = "ComplianceField".template_id AND t.business_id = public.get_user_business_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM public."ComplianceLogTemplate" t WHERE t.template_id = "ComplianceField".template_id AND t.business_id = public.get_user_business_id()));

ALTER TABLE public."AuditHistory" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Business Isolation for AuditHistory" ON public."AuditHistory";
CREATE POLICY "Business Isolation for AuditHistory" ON public."AuditHistory" FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public."ComplianceLogTemplate" t WHERE t.template_id = "AuditHistory".template_id AND t.business_id = public.get_user_business_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM public."ComplianceLogTemplate" t WHERE t.template_id = "AuditHistory".template_id AND t.business_id = public.get_user_business_id()));

ALTER TABLE public."ComplianceFieldValidation" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Business Isolation for ComplianceFieldValidation" ON public."ComplianceFieldValidation";
CREATE POLICY "Business Isolation for ComplianceFieldValidation" ON public."ComplianceFieldValidation" FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public."ComplianceField" f JOIN public."ComplianceLogTemplate" t ON t.template_id = f.template_id
                 WHERE f.field_id = "ComplianceFieldValidation".field_id AND t.business_id = public.get_user_business_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM public."ComplianceField" f JOIN public."ComplianceLogTemplate" t ON t.template_id = f.template_id
                 WHERE f.field_id = "ComplianceFieldValidation".field_id AND t.business_id = public.get_user_business_id()));

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ComplianceSubmissionValue', 'CorrectiveAction', 'Approval', 'DigitalSignature'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'Business Isolation for ' || t, t);
    EXECUTE format(
      'CREATE POLICY %1$I ON public.%2$I FOR ALL TO authenticated '
      'USING (EXISTS (SELECT 1 FROM public."ComplianceSubmission" s WHERE s.submission_id = %2$I.submission_id AND s.business_id = public.get_user_business_id())) '
      'WITH CHECK (EXISTS (SELECT 1 FROM public."ComplianceSubmission" s WHERE s.submission_id = %2$I.submission_id AND s.business_id = public.get_user_business_id()))',
      'Business Isolation for ' || t, t);
  END LOOP;
END $$;

-- Per-person tables.
ALTER TABLE public."push_subscriptions" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Own push subscriptions" ON public."push_subscriptions";
CREATE POLICY "Own push subscriptions" ON public."push_subscriptions" FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));

ALTER TABLE public."UserNotificationPreference" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Own notification preferences" ON public."UserNotificationPreference";
CREATE POLICY "Own notification preferences" ON public."UserNotificationPreference" FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));

RESET check_function_bodies;
