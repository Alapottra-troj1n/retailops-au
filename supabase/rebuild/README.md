# Rebuilding the RetailOps AU database

`migrations/` only ever altered a production database whose original schema was
never committed, so it can't build an empty project on its own. This folder
holds the missing starting point and the exact sequence that was used to build
project `lyrmnhjjilknqsqzvvxy` (December 2026).

## Run order

1. `00_base_schema.sql`: the ~45 core tables as they stood before migration
   001. It also creates the two enums, `get_user_business_id()` and the
   original "Business Isolation for <Table>" RLS policies. Constraint names
   match production, because later migrations drop or replace them by name.
2. Every file listed in `run-order.txt`, in that order. Each name is a file in
   `../../migrations/`, except `patched/…`.
3. `99_finalize.sql`: adds the 19 realtime tables and the storage buckets, and
   revokes public execute on the rate limiter.
4. Optional, after deploying the app: `cron_jobs.template.sql` (fill in the URL
   and secret first).

Each step was applied with the Supabase MCP `apply_migration` tool, with
top-level `BEGIN;`/`COMMIT;` lines stripped, because every migration already
runs in its own transaction. The steps appear in `list_migrations` as
`rebuild_01_…` to `rebuild_69_…`. The same sequence also runs cleanly with
`psql -v ON_ERROR_STOP=1` against a fresh `supabase start`.

## What differs from `migrations/`

| File | Treatment | Why |
|---|---|---|
| 000, 000b, 001a | skipped | Preflight and discovery queries only |
| 001_order_report, 002_shift_checklist_order_category | skipped | Long-form twins of `001_RUN`/`002_RUN`, which are used instead |
| 003_daily_order_task_shift_scope | **skipped** | Makes uniqueness shift-scoped, but the app still upserts on `(business_id, order_date, item_id)` with `shift_id = null` (lib/daily-order-actions.ts); applying it breaks order saving |
| 004_RUN | `004_visitor_log.sql` used instead | Same DDL without the deliberately failing constraint-test insert |
| 005_RUN, 005_visitor_log_reconcile | skipped | Reconcile an old production VisitorLog shape that a fresh 004 never had |
| 006_visitor_arrived_time | skipped | `006_RUN` used (same DDL) |
| 021_remove_get_auth_stats | skipped | Drops a function that never existed here |
| 022 | `patched/` copy | Line 59 hardens `sync_user_business_id_to_auth()`, which doesn't exist |
| 037_genesis_prime_freezer_readings_sign | skipped | One-off data fix for a single production tenant |
