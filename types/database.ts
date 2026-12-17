// ============================================
// Australia Payroll System — Database TypeScript Types
// Matches Supabase PostgreSQL schema exactly
// ============================================

// ==================== ENUMS ====================

export type EmployeeType = 'full_time' | 'part_time' | 'casual' | 'contract';

export type PayCycle = 'weekly' | 'fortnightly' | 'monthly';

export type EmployeeStatus = 'active' | 'inactive' | 'invited';

export type CertificateType = 'RSA' | 'food_safety' | 'first_aid' | 'other';

export type RosterStatus = 'draft' | 'published';

/**
 * Shift type as produced by `getShiftTypeFromTime()` (lib/shift-utils.ts) and
 * written by the roster pages.
 *
 * This union previously listed only morning/afternoon/evening, but the auto-detect
 * helper also returns 'day' (08:00–11:59) and 'night' (21:00–04:59), and the roster
 * module writes those in production — so the narrower type was simply wrong.
 * Widened to match reality rather than changing runtime behaviour that works.
 */
export type ShiftType = 'morning' | 'day' | 'afternoon' | 'evening' | 'night';

export type EventType = 'CLOCK_IN' | 'CLOCK_OUT' | 'BREAK_START' | 'BREAK_END';
export type TimesheetStatus = 'pending' | 'approved' | 'rejected';

/**
 * The `Rate_types` Postgres enum, verbatim. 'public Holiday' really is spelled
 * with a space and a capital H — anything else is rejected on insert.
 *
 * There is no 'evening' member. This union used to claim one, which made the
 * type lie about what the column can hold.
 */
export type RateType = 'weekday' | 'saturday' | 'sunday' | 'public Holiday';

export type PayrollStatus = 'draft' | 'approved' | 'paid';

export type PaymentStatus = 'pending' | 'paid' | 'failed';

export type AuditAction = 'INSERT' | 'UPDATE' | 'DELETE';

/**
 * 'custom' is an owner-defined role. The value here is only the internal
 * discriminator — the human-readable name ("Head Chef", "Bookkeeper") lives on
 * the CustomRole row that User.custom_role_id points at, and what such a user
 * may actually do comes from that row's `permissions` matrix rather than from
 * any allow-list. See lib/permissions/.
 */
export type UserRole = 'owner' | 'manager' | 'supervisor' | 'custom';
export type EmployeeRole = 'employee' | 'manager' | 'supervisor' | 'custom';

/**
 * Access a custom role has to one module. Absent key == 'none'.
 *
 * A SCALE, not a set of flags — each level contains the one before it. 'edit'
 * sits between 'read' and 'write' for the common case of someone trusted to
 * add and change records but not to destroy them: it satisfies every mutation
 * except an HTTP DELETE. 'write' is the full grant, deletion included.
 *
 * The stored values are load-bearing: they live in every CustomRole.permissions
 * blob and in ~132 requirePermission() calls, so 'write' keeps meaning "full"
 * and existing rows keep working with no migration.
 */
export type AccessLevel = 'none' | 'read' | 'edit' | 'write';

/**
 * What an operation REQUIRES, which is not the same vocabulary as what a role
 * HAS: 'write' as a need means "any mutation", satisfied by the 'edit' level;
 * 'delete' is the need only an HTTP DELETE raises, and only 'write' meets it.
 */
export type AccessNeed = 'read' | 'write' | 'delete';

/** Module key -> access level. Keys are ModuleKey from lib/permissions/modules.ts. */
export type PermissionMap = Record<string, AccessLevel>;


// ==================== ORDER GUIDE ENUMS ====================

export type OrderingMethod = 'portal' | 'phone' | 'sms' | 'email' | 'rep' | 'metcash';
export type OrderFrequency = 'daily' | 'weekly' | 'specific_days' | 'manual';
export type StockStatus    = 'enough' | 'low' | 'out_of_stock' | 'not_checked';
export type OrderStatus    = 'pending' | 'ordered' | 'not_required' | 'issue';

export type SwapStatus = 'pending_acceptance' | 'pending_approval' | 'approved' | 'rejected' | 'cancelled' | 'expired';

export type XeroSyncStatus = 'pending' | 'synced' | 'failed';

// ==================== TABLE TYPES ====================

export interface Business {
  business_id: string;
  business_name: string;
  abn: string;
  state: string;
  labour_threshold_min: number;
  labour_theshold_max: number;
  created_at: string;
  updated_at: string | null;
  timezone: string | null;
  /** Global toggle: allow managers/supervisors to receive attendance clock notifications */
  notify_managers_attendance: boolean;
  /** Global toggle: allow managers to receive SHIFT_SWAP_REQUESTED notifications */
  notify_managers_shifts?: boolean;
  /** Global toggle: allow managers to receive TIMESHEET_SUBMITTED notifications */
  notify_managers_timesheets?: boolean;
  /** Global toggle: allow managers to receive LEAVE_REQUESTED notifications */
  notify_managers_leave?: boolean;
  /** Global toggle: allow managers to receive EMPLOYEE_JOINED notifications */
  notify_managers_new_members?: boolean;
  /** Repeat reminders for unfinished shift tasks (migration 049). */
  task_reminders_enabled?: boolean;
  task_reminder_interval_minutes?: number;
  /** WhatsApp assistant switches (migration 053) — see lib/whatsapp/access.ts. */
  whatsapp_assistant_enabled?: boolean;
  whatsapp_allow_managers?: boolean;
  whatsapp_allow_staff?: boolean;
  /** Timesheet rules (migration 036) — see lib/timesheet-settings.ts. */
  timesheet_auto_approve?: boolean;
  timesheet_auto_approve_tolerance_minutes?: number;
  timesheet_grace_minutes?: number;
  timesheet_rounding_minutes?: number;
  timesheet_rounding_mode?: "up" | "nearest";
  pay_week_start_day?: number;
  /** Superannuation guarantee, percent of gross (migration 036). */
  super_rate?: number;
}

export interface User {
  user_id: string;
  business_id: string;
  role: UserRole;
  first_name: string;
  last_name: string;
  created_at: string;
  updated_at: string;
  // Owner can grant this to specific managers for Liquor Key Items access
  can_order_liquor: boolean;
  /** Owner can let a manager correct shifts that already happened (migration 048). */
  can_edit_past_shifts?: boolean;
  /**
   * The person's PRIMARY custom role, kept equal to the primary row in
   * UserCustomRole by set_user_custom_roles() (migration 038). The full set of
   * roles a person holds lives in that table, not here.
   */
  custom_role_id: string | null;
}

/**
 * One custom role a person holds (migration 038). A person keeps their base
 * role in User.role and may hold up to MAX_CUSTOM_ROLES of these on top of it.
 */
export interface UserCustomRole {
  user_id: string;
  role_id: string;
  business_id: string;
  is_primary: boolean;
  assigned_by: string | null;
  assigned_at: string;
}

/** A held role as the employee APIs return it — enough to render a chip. */
export interface HeldRoleSummary {
  role_id: string;
  name: string;
  is_primary: boolean;
}

/**
 * An owner-defined role. Created and edited from /owner/settings/roles; the
 * owner names it and ticks which modules it can read or write. Soft-deleted
 * (is_active = false) rather than removed so AuditLog rows stay resolvable.
 */
export interface CustomRole {
  role_id: string;
  business_id: string;
  /** Owner-supplied display name, e.g. "Head Chef". */
  name: string;
  /**
   * First URL segment for this role, e.g. "head-chef" — derived from `name`.
   * Null only on a pre-028 row; the middleware falls back to the canonical
   * /owner and /manager paths when it is missing.
   */
  slug: string | null;
  description: string | null;
  permissions: PermissionMap;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface Employee {
  employee_id: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  email: string | null;
  dob: string | null;
  bank_account_name: string | null;
  bank_bsb: string | null;
  bank_account_number: string | null;
  abn: string | null;
  tfn: string | null;
  emergency_contact_name: string | null;
  emergency_contact_phone: string | null;
  employment_type: EmployeeType | null;
  role_title: string | null;
  pay_cycle: PayCycle | null;
  start_date: string;
  end_date: string | null;
  created_at: string;
  updated_at: string | null;
  business_id: string;
  user_id: string | null;
  status: EmployeeStatus;
  role: EmployeeRole;
  /**
   * Set by GET /api/employees and GET /api/employees/[id] when the person holds
   * an owner-defined role. Not a stored Employee column — the system role lives
   * on User — but every list that prints an access level needs them, and reading
   * them off the row is what stops "custom" being rendered as "Staff".
   */
  custom_role_id?: string | null;
  /** The custom role's display name. Null once the role is deleted. */
  role_name?: string | null;
  /** Every custom role held, primary first. Empty when none. */
  custom_roles?: HeldRoleSummary[];
}

export interface EmployeeRateHistory {
  rate_history_id: string;
  weekday_rate: number;
  saturday_multiplier: number;
  sunday_multiplier: number;
  public_holiday_multiplier: number | null;
  evening_rate: number | null;
  evening_start_time: number | null;
  evening_end_time: number | null;
  effective_from: string;
  effective_to: string | null;
  created_bv: string | null;
  created_at: string;
  employee_id: string;
  business_id: string;
}

export interface Certificate {
  certificate_id: string;
  employee_id: string;
  certificate_type: CertificateType | null;
  file_url: string;
  issue_date: string;
  expiry_date: string | null;
  created_at: string;
  updated_at: string;
}

export interface Roster {
  roster_id: string;
  business_id: string;
  start_date: string;
  end_date: string;
  status: RosterStatus;
  created_by: string;
  published_at: string;
  created_at: string;
  updated_at: string;
}

export type ShiftStatus = 'draft' | 'published';

export interface Shift {
  shift_id: string;
  roster_id: string | null;
  employee_id: string | null;
  shift_date: string;
  start_time: string;
  end_time: string;
  shift_type: ShiftType;
  shift_status: ShiftStatus;
  created_at: string;
  updated_at: string;
  business_id: string;
}

export interface AttendanceLog {
  log_id: string;
  business_id: string;
  employee_id: string | null;
  event_type: EventType;
  device_info: string | null;
  override_by: string | null;
  override_reason: string | null;
  created_at: string;
  timestamp: string;
  updated_at: string | null;
}

export interface TimeSheet {
  timesheet_id: string;
  created_at: string;
  employee_id: string;
  business_id: string;
  approved_by: string | null;
  gross_pay: number;
  status: TimesheetStatus | null;
  approved_at: string | null;
  flags: string | null;
  notes: string | null;
  updated_at: string | null;
  rate_type: RateType | null;
  rostered_start: string | null;
  rostered_end: string | null;
  rostered_hours: number | null;
  actual_start: string | null;
  actual_end: string | null;
  actual_hours: number | null;
  hourly_rate: number;
  date: string;
  overtime_hours: number | null;
  break_hours: number | null;
  /**
   * The payroll run that paid these hours; NULL means unpaid (migration 009).
   *
   * The duplicate-period guard only catches an EXACT period match, so without
   * this an overlapping period re-read and re-paid the same approved timesheets.
   * ON DELETE SET NULL, so deleting a payroll releases its hours for repayment.
   */
  paid_in_payroll_id: string | null;
}

export interface Payroll {
  payroll_id: string;
  created_at: string;
  business_id: string;
  period_start: string;
  period_end: string;
  total_gross: number;
  total_net: number;
  /** Sum of PayrollLine.super_amount (migration 036). */
  total_super?: number;
  approved_by: string | null;
  approved_at: string | null;
  updated_at: string;
  status: PayrollStatus;
}

export interface PayrollLine {
  PayrollLine_id: string;
  employee_id: string | null;
  gross_wages: number;
  additions: number;
  deductions: number;
  net_pay: number | null;
  hours_breakdown: any | null;
  /** Employer super on gross_wages at the business rate (migration 036). Not deducted. */
  super_amount?: number;
  payment_date: string | null;
  created_at: string;
  payment_status: PaymentStatus | null;
  payroll_id: string;
  updated_at: string | null;
}

export interface AuditLog {
  audit_id: string;
  business_id: string;
  table_name: string;
  record_id: string;
  action: AuditAction | null;
  changed_by: string | null;
  changed_at: string;
  before_value: any | null;
  after_value: any | null;
  reason: string | null;
  created_at: string;
}

/** Who owns SalesData.total_sales for a given day. See migration 024 STEP 5. */
export type SalesDataSource = 'manual' | 'shift_rollup';

export interface SalesData {
  Sales_id: string;
  business_id: string;
  sales_date: string;
  total_sales: number;
  cogs: number;
  gross_profit: number | null;
  top_skus: any | null;
  /** 'shift_rollup' days are owned by the rollup; POST /api/sales refuses them. */
  source: SalesDataSource;
  created_at: string;
  updated_at: string | null;
}

/** How a shift record was captured. 'image' rows were extracted then confirmed. */
export type ShiftSaleSource = 'manual' | 'image';

/**
 * One POS end-of-shift docket, stored as printed.
 *
 * Column names match `ShiftReportFigures` in lib/sales-engine.ts so the form,
 * the engine and the table need no mapping layer between them. Nothing here is
 * derived — `nett_sales` in particular is the PRINTED value, which is what lets
 * `reconcileShift()` detect a misread. See migration 024.
 */
export interface ShiftSale {
  shift_sale_id: string;
  business_id: string;

  trading_date: string;
  register_number: string;
  shift_number: number | null;
  shift_identifier: string | null;
  receipt_number: string | null;
  z_report_label: string | null;
  shift_start: string | null;
  shift_end: string | null;

  /**
   * The operator VERBATIM as the docket prints it — "Clerk 2", or
   * "Clerk 1 and 2" for a shared drawer. This string is the whole clerk
   * dimension; there is deliberately no mapping to Employee (migration 025).
   */
  operator_label: string;
  operator_code: string | null;

  gross_sales: number;
  rounding: number;
  nett_sales: number;

  cash_count: number;
  cash_sales: number;
  eftpos_count: number;
  eftpos_sales: number;

  opening_float: number;
  safe_drop_count: number;
  safe_drop_total: number;
  cash_in_drawer: number | null;

  eftpos_in_drawer: number | null;

  gst_ex_sales: number | null;
  gst_inc_sales: number | null;
  gst_collected: number | null;

  error_correct_count: number;
  error_correct_total: number;
  cancel_count: number;
  cancel_total: number;
  no_sale_count: number;

  payouts: any;

  source: ShiftSaleSource;
  image_bucket: string | null;
  image_path: string | null;
  extraction_model: string | null;
  extraction_payload: any | null;
  /** Advisory only — trust comes from reconciliation, not from this. */
  extraction_confidence: any | null;
  reviewed_by: string | null;
  reviewed_at: string;
  notes: string | null;

  // ── Sales Entry task (migration 051) — all optional before it runs ──
  shift_id?: string | null;
  checklist_item_id?: string | null;
  entered_by?: string | null;
  entered_by_employee_id?: string | null;
  submitted_at?: string | null;
  locked_at?: string | null;
  edit_count?: number;
  safe_drop_slip_total?: number | null;
  /** cash_sales - safe_drop_total. */
  drawer_variance?: number | null;
  variance_flagged?: boolean;
  image_purged_at?: string | null;

  created_at: string;
  updated_at: string | null;
}

export type ShiftSaleInsert = Omit<ShiftSale, 'shift_sale_id' | 'created_at' | 'updated_at' | 'reviewed_at'>
  & { shift_sale_id?: string; reviewed_at?: string };

export interface ShiftSwapRequest {
  request_id: string;
  business_id: string;
  requester_id: string;
  shift_id: string;
  target_employee_id: string | null;
  target_shift_id: string | null;
  status: SwapStatus;
  manager_id: string | null;
  manager_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface LeaveType {
  leave_type_id: string;
  business_id: string;
  name: string;
  is_paid: boolean;
  accrual_rate: number | null;
  max_carry_over: number | null;
  requires_doc: boolean;
  created_at: string;
  updated_at: string | null;
}

export interface LeaveBalance {
  balance_id: string;
  employee_id: string;
  leave_type_id: string;
  business_id: string;
  accrued_hours: number;
  taken_hours: number;
  pending_hours: number;
  year: number;
  last_accrual_at: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface LeaveRequest {
  request_id: string;
  employee_id: string;
  leave_type_id: string;
  business_id: string;
  start_date: string;
  end_date: string;
  total_hours: number;
  reason: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  reviewed_by: string | null;
  reviewed_at: string | null;
  rejection_reason: string | null;
  document_url: string | null;
  /**
   * The payroll run that paid this leave; NULL means unpaid (migration 008).
   * `ON DELETE SET NULL`, so deleting a payroll releases its leave for repayment
   * instead of double-paying it on the next run.
   */
  paid_in_payroll_id: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface AttendanceEditRequest {
  request_id: string;
  business_id: string;
  employee_id: string;
  attendance_log_id: string | null;
  requested_actual_start: string | null;
  requested_actual_end: string | null;
  requested_break_hours: number | null;
  reason: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  reviewed_by: string | null;
  reviewed_at: string | null;
  manager_note: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface PublicHoliday {
  holiday_id: string;
  business_id: string;
  name: string;
  date: string;
  state: string;
  is_national: boolean;
  year: number;
  source: string | null;
  created_at: string;
}

export interface XeroConfig {
  config_id: string;
  business_id: string;
  tenant_id: string;
  access_token: string;
  refresh_token: string;
  token_expires_at: string;
  created_at: string;
  updated_at: string;
}


export interface XeroSync {
  sync_id: string;
  business_id: string;
  payroll_id: string;
  status: XeroSyncStatus;
  xero_invoice_id: string | null;
  error_message: string | null;
  synced_at: string | null;
  created_at: string;
}

export interface EmployeeAvailability {
  availability_id: string;
  business_id: string;
  employee_id: string;
  date: string;
  is_available: boolean;
  reason: string | null;
  created_at: string;
  updated_at: string;
}

// ==================== CHECKLIST TABLES ====================

export interface ChecklistTemplate {
  template_id: string;
  business_id: string;
  name: string;
  category: string;
  description: string | null;
  is_active: boolean;
  sort_order: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  selected_categories?: string[] | null;
  /** Monthly deadline window (migration 069): from day X to day Y, due at a time. Null = old-style Monthly. */
  window_start_day?: number | null;
  window_due_day?: number | null;
  window_due_time?: string | null;
}

export interface ChecklistTemplateItem {
  item_id: string;
  template_id: string;
  business_id: string;
  task_text: string;
  instructions: string | null;
  is_required: boolean;
  proof_image_required: boolean;
  is_active: boolean;
  sort_order: number;
  created_at: string;
  item_type?: 'task' | 'order' | 'compliance_log' | 'sales_entry';
  compliance_template_id?: string | null;
  order_category_id?: string | null;
  /** Due times (migration 069): [{ type: 'shift_start' } | { type: 'clock', time: 'HH:MM' }]. Null = no due time. */
  due_times?: unknown;
  /** Reminder repeat for a timed task, minutes (migration 069, default 15). */
  remind_every_minutes?: number;
}

export interface ShiftTypeTemplateDefault {
  mapping_id: string;
  business_id: string;
  shift_type: string;
  template_id: string;
  created_by: string;
  created_at: string;
}

export type ShiftChecklistItemStatus = 'pending' | 'done' | 'not_done' | 'not_applicable';

// ==================== ORDER GUIDE TABLES ====================

export interface OrderSupplier {
  supplier_id: string;
  business_id: string;
  supplier_name: string;
  contact_person: string | null;
  phone: string | null;
  email: string | null;
  /** Portal URL for reference only — passwords are NEVER stored */
  portal_url: string | null;
  order_cutoff_time: string | null;   // e.g. '14:00:00'
  delivery_days: string[] | null;     // e.g. ['Mon','Wed','Fri']
  ordering_method: OrderingMethod | null;
  notes: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface OrderCategory {
  category_id: string;
  business_id: string;
  category_name: string;
  default_supplier_id: string | null;
  default_ordering_method: OrderingMethod | null;
  order_days: string[] | null;
  cutoff_time: string | null;         // e.g. '14:00:00'
  responsible_role: string;           // 'owner' | 'manager'
  is_active: boolean;
  is_archived: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface OrderGuideItem {
  item_id: string;
  business_id: string;
  category_id: string;
  supplier_id: string | null;         // Overrides category default if set
  product_name: string;
  product_code: string | null;
  is_priority: boolean;
  min_stock_qty: number;
  max_stock_qty: number;
  default_order_qty: number | null;   // Fallback when no min/max logic applies
  unit: string;                       // each, box, carton, crate, kg, tray...
  order_frequency: OrderFrequency;
  order_days: string[] | null;        // Used when frequency = 'specific_days'
  ordering_method: OrderingMethod | null;
  ordering_instruction: string | null;
  comment: string | null;
  is_active: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}


export interface DailyOrderTask {
  order_task_id: string;
  business_id: string;
  order_date: string;                 // 'YYYY-MM-DD'
  category_id: string;
  item_id: string;
  supplier_id: string | null;
  suggested_qty: number | null;       // max - current, when current <= min
  current_stock_qty: number | null;   // Entered by manager during stock check
  final_qty: number | null;           // Confirmed/adjusted quantity
  stock_status: StockStatus;
  order_status: OrderStatus;
  /** FK → User.user_id  (manager role lives in User, not Employee) */
  ordered_by: string | null;
  ordered_at: string | null;
  comment_reason: string | null;      // Required when order_status = 'issue'
  order_reference: string | null;
  /** Auto-detected: shift checklist template category = 'ordering' */
  shift_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface ShiftChecklistItem {
  checklist_item_id: string;
  shift_id: string;
  business_id: string;
  task_text: string;
  instructions: string | null;
  is_required: boolean;
  proof_image_required: boolean;
  sort_order: number;
  status: ShiftChecklistItemStatus;
  reason: string | null;
  completed_by: string | null;
  completed_at: string | null;
  source_template_id: string | null;
  source_item_id: string | null;
  proof_image_url: string | null;
  created_at: string;
  updated_at: string;
  item_type?: 'task' | 'order' | 'compliance_log' | 'sales_entry';
  compliance_template_id?: string | null;
  compliance_submission_id?: string | null;
  /** The ShiftSale a sales_entry task produced (migration 051). */
  shift_sale_id?: string | null;
  /**
   * Order category this task belongs to (migration 002).
   * Replaces parsing the category name out of `task_text`, which broke silently
   * whenever a category was renamed or a task was named freely.
   * Null on rows created before the migration — all on shifts that have ended.
   */
  order_category_id?: string | null;
  /**
   * Why the task is on the shift (migration 040). Task re-sync only adds and
   * removes `type_default` tasks, keeps `manual` templates, and never touches
   * `adhoc` ones. NULL on legacy rows: read as adhoc without a template,
   * type_default with one.
   */
  attach_source?: ShiftTaskAttachSource | null;
  /** The shared task this copy mirrors (migration 069): ticking one ticks all. */
  shop_task_id?: string | null;
  /** '<period_key> <occurrence_key>', e.g. '2026-12-17 12:00' or '2026-12 month' (migration 069). */
  occurrence_key?: string | null;
}

/**
 * A task done once per shop (migration 069): a timed check on one day, or a
 * monthly deadline task. Times are business-local, like Shift.start_time.
 */
export interface ShopTask {
  shop_task_id: string;
  business_id: string;
  source_item_id: string;
  source_template_id: string | null;
  task_text: string;
  kind: 'timed' | 'monthly';
  period_key: string;
  occurrence_key: string;
  opens_local: string;
  due_local: string;
  overdue_local: string;
  is_required: boolean;
  remind_every_minutes: number;
  status: ShiftChecklistItemStatus;
  reason: string | null;
  late_reason: string | null;
  completed_by: string | null;
  completed_at: string | null;
  proof_image_url: string | null;
  compliance_submission_id: string | null;
  last_reminded_at: string | null;
  overdue_alerted_at: string | null;
  final_alerted_at: string | null;
  created_at: string;
  updated_at: string;
}

export type ShiftTaskAttachSource = 'type_default' | 'manual' | 'adhoc';

// ==================== INSERT TYPES (for creating new records) ====================

export type BusinessInsert = Omit<Business, 'business_id' | 'created_at' | 'updated_at'> & {
  business_id?: string;
};

export type UserInsert = Omit<User, 'created_at' | 'updated_at'>;

export type EmployeeInsert = Omit<Employee, 'created_at' | 'updated_at'> & {
  status?: EmployeeStatus;
};

export type EmployeeRateHistoryInsert = Omit<EmployeeRateHistory, 'rate_history_id' | 'created_at'> & {
  rate_history_id?: string;
  saturday_multiplier?: number;
  sunday_multiplier?: number;
  public_holiday_multiplier?: number;
};

export type RosterInsert = Omit<Roster, 'roster_id' | 'created_at' | 'updated_at' | 'published_at'> & {
  roster_id?: string;
};

export type ShiftInsert = Omit<Shift, 'shift_id' | 'created_at' | 'updated_at'> & {
  shift_id?: string;
};

export type AttendanceLogInsert = Omit<AttendanceLog, 'log_id' | 'created_at'> & {
  log_id?: string;
};

export type TimeSheetInsert = Omit<
  TimeSheet,
  'timesheet_id' | 'created_at' | 'updated_at' | 'paid_in_payroll_id'
> & {
  timesheet_id?: string;
  /** Optional on insert — newly generated hours are unpaid until a payroll stamps them. */
  paid_in_payroll_id?: string | null;
};

export type PayrollInsert = Omit<Payroll, 'payroll_id' | 'created_at' | 'updated_at'> & {
  payroll_id?: string;
  updated_at?: string;
};

export type PayrollLineInsert = Omit<PayrollLine, 'PayrollLine_id' | 'created_at' | 'updated_at'> & {
  PayrollLine_id?: string;
  updated_at?: string;
};

// `source` and `updated_at` are optional on insert: the column defaults to
// 'manual', which is correct for the quick-entry form. The rollup sets both
// explicitly.
export type SalesDataInsert = Omit<SalesData, 'Sales_id' | 'created_at' | 'source' | 'updated_at'> & {
  Sales_id?: string;
  source?: SalesDataSource;
  updated_at?: string | null;
};

export type ShiftSwapRequestInsert = Omit<ShiftSwapRequest, 'request_id' | 'created_at' | 'updated_at'> & {
  request_id?: string;
};

export type LeaveTypeInsert = Omit<LeaveType, 'leave_type_id' | 'created_at' | 'updated_at'> & {
  leave_type_id?: string;
};

export type LeaveBalanceInsert = Omit<LeaveBalance, 'balance_id' | 'created_at' | 'updated_at'> & {
  balance_id?: string;
};

export type LeaveRequestInsert = Omit<
  LeaveRequest,
  'request_id' | 'created_at' | 'updated_at' | 'paid_in_payroll_id'
> & {
  request_id?: string;
  /** Optional on insert — new leave is always unpaid until a payroll stamps it. */
  paid_in_payroll_id?: string | null;
};

export type AttendanceEditRequestInsert = Omit<AttendanceEditRequest, 'request_id' | 'created_at' | 'updated_at'> & {
  request_id?: string;
};

export type PublicHolidayInsert = Omit<PublicHoliday, 'holiday_id' | 'created_at'> & {
  holiday_id?: string;
};

export type XeroConfigInsert = Omit<XeroConfig, 'config_id' | 'created_at' | 'updated_at'> & {
  config_id?: string;
};


export type XeroSyncInsert = Omit<XeroSync, 'sync_id' | 'created_at'> & {
  sync_id?: string;
};

export type EmployeeAvailabilityInsert = Omit<EmployeeAvailability, 'availability_id' | 'created_at' | 'updated_at'> & {
  availability_id?: string;
  updated_at?: string;
};

// ==================== ORDER GUIDE INSERT TYPES ====================

export type OrderSupplierInsert = Omit<OrderSupplier, 'supplier_id' | 'created_at' | 'updated_at'> & {
  supplier_id?: string;
};

export type OrderCategoryInsert = Omit<OrderCategory, 'category_id' | 'created_at' | 'updated_at'> & {
  category_id?: string;
  is_archived?: boolean;
};

export type OrderGuideItemInsert = Omit<OrderGuideItem, 'item_id' | 'created_at' | 'updated_at'> & {
  item_id?: string;
  is_priority?: boolean;
};

export type DailyOrderTaskInsert = Omit<DailyOrderTask, 'order_task_id' | 'created_at' | 'updated_at'> & {
  order_task_id?: string;
};

// ==================== CHECKLIST INSERT TYPES ====================

export type ChecklistTemplateInsert = Omit<ChecklistTemplate, 'template_id' | 'created_at' | 'updated_at'> & {
  template_id?: string;
};

export type ChecklistTemplateItemInsert = Omit<ChecklistTemplateItem, 'item_id' | 'created_at' | 'proof_image_required'> & {
  item_id?: string;
  proof_image_required?: boolean;
  item_type?: 'task' | 'order' | 'compliance_log' | 'sales_entry';
  compliance_template_id?: string | null;
  order_category_id?: string | null;
};

export type ShiftTypeTemplateDefaultInsert = Omit<ShiftTypeTemplateDefault, 'mapping_id' | 'created_at'> & {
  mapping_id?: string;
};

export type ShiftChecklistItemInsert = Omit<ShiftChecklistItem, 'checklist_item_id' | 'created_at' | 'updated_at' | 'proof_image_url' | 'proof_image_required'> & {
  checklist_item_id?: string;
  reason?: string | null;
  completed_by?: string | null;
  completed_at?: string | null;
  source_template_id?: string | null;
  source_item_id?: string | null;
  proof_image_url?: string | null;
  proof_image_required?: boolean;
  item_type?: 'task' | 'order' | 'compliance_log' | 'sales_entry';
  compliance_template_id?: string | null;
  compliance_submission_id?: string | null;
  order_category_id?: string | null;
  attach_source?: ShiftTaskAttachSource | null;
};

// ==================== COMPLIANCE LOG ENGINE TABLES ====================

export interface ComplianceLogTemplate {
  template_id: string;
  business_id: string;
  name: string;
  description: string | null;
  is_active: boolean;
  is_archived: boolean;
  days_of_week: string[] | null;
  effective_date: string;
  expiry_date: string | null;
  manager_approval_required: boolean;
  employee_signature_required: boolean;
  manager_signature_required: boolean;
  photo_required: boolean;
  corrective_action_required: boolean;
  notification_recipients: string[] | null;
  created_at: string;
  updated_at: string;
}

export interface ComplianceField {
  field_id: string;
  template_id: string;
  label: string;
  field_type: string;
  instructions: string | null;
  is_required: boolean;
  sort_order: number;
  grid_columns_json: any | null;
  /**
   * Ordered choice list for the field types that have one — 'dropdown' and
   * 'checklist' — as an array of strings. NULL for every other type.
   * See migrations/031_compliance_field_options.sql.
   */
  options_json: string[] | null;
  created_at: string;
  updated_at: string;
}

export interface ComplianceFieldValidation {
  validation_id: string;
  field_id: string;
  min_value: number | null;
  max_value: number | null;
  accepted_range_start: number | null;
  accepted_range_end: number | null;
  regex_pattern: string | null;
  duplicate_hours_window: number | null;
  conditional_field_id: string | null;
  conditional_value: string | null;
  created_at: string;
}

export interface ComplianceSubmission {
  submission_id: string;
  template_id: string;
  shift_id: string | null;
  user_id: string | null;
  business_id: string;
  status: 'completed' | 'pending_approval' | 'approved' | 'rejected';
  /** AuditHistory.version of the template when this log was submitted.
   *  NULL for submissions predating versioning. */
  template_version: number | null;
  notes: string | null;
  gps_coordinates: any | null;
  /** When the reading was taken. For a manual log this may be in the past. */
  submitted_at: string;
  updated_at: string;
  /** Added by hand from the History tab rather than submitted from the form (migration 047). */
  is_manual: boolean;
  /** Who typed a manual log in; user_id is whose reading it is. NULL for form submissions. */
  entered_by: string | null;
  /** When a manual log was typed in. NULL for form submissions. */
  entered_at: string | null;
  /** Why a manual log was entered by hand. NULL for form submissions. */
  manual_reason: string | null;
}

export interface ComplianceSubmissionValue {
  value_id: string;
  submission_id: string;
  field_id: string;
  row_index: number;
  value_text: string | null;
  is_valid: boolean;
  validation_error: string | null;
  created_at: string;
}

export interface CorrectiveAction {
  action_id: string;
  submission_id: string;
  user_id: string | null;
  action_taken: string;
  created_at: string;
}

export interface Approval {
  approval_id: string;
  submission_id: string;
  manager_id: string;
  status: 'approved' | 'rejected';
  notes: string | null;
  approved_at: string;
}

export interface DigitalSignature {
  signature_id: string;
  submission_id: string;
  user_id: string;
  signer_role: 'employee' | 'manager';
  signature_url: string;
  signed_at: string;
}

export interface AuditHistory {
  history_id: string;
  template_id: string;
  version: number;
  changed_by: string;
  changes_json: any;
  created_at: string;
}

// ==================== COMPLIANCE LOG INSERT TYPES ====================

export type ComplianceLogTemplateInsert = Omit<ComplianceLogTemplate, 'template_id' | 'created_at' | 'updated_at'> & {
  template_id?: string;
};

export type ComplianceFieldInsert = Omit<ComplianceField, 'field_id' | 'created_at' | 'updated_at'> & {
  field_id?: string;
};

export type ComplianceFieldValidationInsert = Omit<ComplianceFieldValidation, 'validation_id' | 'created_at'> & {
  validation_id?: string;
};

export type ComplianceSubmissionInsert = Omit<ComplianceSubmission, 'submission_id' | 'submitted_at' | 'updated_at' | 'is_manual' | 'entered_by' | 'entered_at' | 'manual_reason'> & {
  submission_id?: string;
  submitted_at?: string;
  is_manual?: boolean;
  entered_by?: string | null;
  entered_at?: string | null;
  manual_reason?: string | null;
};

export type ComplianceSubmissionValueInsert = Omit<ComplianceSubmissionValue, 'value_id' | 'created_at'> & {
  value_id?: string;
};

export type CorrectiveActionInsert = Omit<CorrectiveAction, 'action_id' | 'created_at'> & {
  action_id?: string;
};

export type ApprovalInsert = Omit<Approval, 'approval_id' | 'approved_at'> & {
  approval_id?: string;
};

export type DigitalSignatureInsert = Omit<DigitalSignature, 'signature_id' | 'signed_at'> & {
  signature_id?: string;
};


// ==================== VISITOR LOG ENUMS ====================

export type VisitorType = 'contractor' | 'delivery' | 'auditor' | 'rep' | 'guest' | 'other';

/** Soft void only — rows are never deleted. */
export type VisitorRecordStatus = 'active' | 'voided';

// ==================== VISITOR LOG TABLES ====================

export interface VisitorLog {
  visit_id: string;
  business_id: string;

  visitor_name: string;
  visitor_company: string | null;
  visitor_phone: string | null;
  visitor_type: VisitorType;
  visit_purpose: string | null;

  /** UTC ISO instant of arrival. */
  arrived_at: string;
  /** Business-local calendar day (YYYY-MM-DD) of arrived_at. Written by the engine. */
  visit_date: string;
  /** Business-local time of day (HH:mm) of arrived_at. Derived; powers time search. */
  arrived_time: string | null;
  /** RESERVED for a future sign-out feature. Nothing reads or writes it in v1. */
  departed_at: string | null;

  /** Null when the visitor did not sign. url and signed_at travel together. */
  visitor_signature_url: string | null;
  visitor_signature_path: string | null;
  visitor_signed_at: string | null;

  /** Photos attached when recording (migration 068): paths in visitor-attachments. Empty after the 30-day clean-up. */
  attachment_paths?: string[];
  /** Set when the 30-day clean-up removed the photos. */
  attachments_purged_at?: string | null;

  recorded_by: string | null;
  notes: string | null;

  record_status: VisitorRecordStatus;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;

  created_at: string;
  updated_at: string | null;
}

// ==================== VISITOR LOG INSERT TYPES ====================

export type VisitorLogInsert = Omit<VisitorLog, 'visit_id' | 'created_at' | 'updated_at'> & {
  visit_id?: string;
};


// ==================== API RESPONSE TYPES ====================

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}
