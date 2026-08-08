# Migrations — Phase 3 (Order Guide)

Written for review, **not yet run anywhere.** I had no access to the live schema, so every assumption is
derived from `types/database.ts` and the application code — which may have drifted. `000_preflight_checks.sql`
exists to confirm or refute each one before you touch anything.

## Correction — what is actually broken

An earlier analysis claimed ordering enforcement did not work at all. **That was wrong**, and the
priority order changed once it was corrected.

Ordering enforcement **does** work today, via the generic checklist gate:

```
copyTemplateTasksToShift creates the ordering task as is_required: true, status: 'pending'
                                                    (checklist-engine.ts:250)
   └─ validateClockOutChecklist blocks clock-out on any required pending item
        └─ to clear it the employee must tick it done
             └─ which runs verifyOrderingTaskCompleteness
                  └─ which requires an OrderReport to exist
```

So an employee who has not ordered genuinely cannot clock out. `validateOrderCompletion` — the
order-specific second gate — is largely inert, but it is **redundant**, not load-bearing.

**The real hole is narrower.** `verifyOrderingTaskCompleteness` recognises an ordering task only by
`task_text.startsWith('Order ')` (`checklist-engine.ts:1097`). But task text is free-form
(`checklist-engine.ts:233` — custom template items supply their own). So:

| Task name | Gate |
|---|---|
| `Order Fruit & Veg` (default) | ✅ enforced |
| `Order Fruit and Veg` — category since renamed | ❌ bypassed |
| `Produce order — morning` (custom item) | ❌ **bypassed** |

Bypassed tasks return `allowed: true`, so staff tick them without ordering and clock out.

**Consequence for these migrations:**

- **002 is the valuable one.** It replaces the name match with a real category id, closing that bypass.
  Section 6 of that file lists exactly which tasks are unguarded today.
- **003 is tidiness, not a safety fix.** It makes a redundant gate consistent. Worth doing, low urgency.
- **001 remains a durability fix** — order confirmations currently live in the audit log.

## Files

| File | Plan item | Effect | Safe to run early? |
|---|---|---|---|
| `000_preflight_checks.sql` | — | **Read-only.** Verifies assumptions. | Yes — run first |
| `001_order_report.sql` | 3.1 | Creates `OrderReport`, backfills from `AuditLog` | Yes — additive, nothing reads it yet |
| `002_shift_checklist_order_category.sql` | 3.3 | Adds `ShiftChecklistItem.order_category_id`, backfills | Yes — additive |
| `003_daily_order_task_shift_scope.sql` | 3.4 | Widens the `DailyOrderTask` unique constraint | **No — see below** |

## Order of operations

```
1. Run 000 (read-only). Resolve anything it flags.
   └─ BLOCKING: if AuditLog.after_value is not jsonb, stop and tell me —
      that also means Batch 5 must not deploy.

2. Run 001 and 002. Both additive; existing behaviour unchanged.

3. Application changes (I write these once you've run the above):
   • join on order_category_id instead of parsing task_text
   • read OrderReport instead of AuditLog
   • stamp shift_id in generateDailyOrderTasks + fix its idempotency check

4. Deploy that code.

5. THEN run 003.
```

Step 5 is last on purpose. 003 widens a uniqueness rule; between running it and deploying the code that
stamps `shift_id`, duplicate shift-less tasks become possible where the old constraint forbade them.

## Before you start

- **Take a backup.** 001's backfill reads a table you cannot reconstruct if something goes wrong.
- **Run in a transaction.** 001 and 002 end with a verification `SELECT` before `COMMIT` — read it and
  `ROLLBACK` if the numbers look wrong.
- **Staging first**, if you have one with representative data.

## Things I could not determine, and chose conservatively

**Column types.** Everything is `string` in `types/database.ts`, so I assumed `uuid` throughout. Preflight
section B prints the truth. `AuditLog.record_id` is the likeliest mismatch — it stores ids from many tables,
so it may well be `text`. 001 casts it with `::uuid`; if it is text holding non-UUID values for other
tables, the `WHERE table_name = 'OrderReport'` filter keeps those out of the cast.

**RLS.** Plan item 0.5 is still open, so 001 leaves the RLS block **commented out**. Enabling RLS with no
policy would silently break every non-service-role read of the new table. Match whatever your other tenant
tables do — and if they have no RLS at all, that itself is worth knowing.

**Historical `shift_id` backfill — deliberately not done.** A day may have had several shifts and nothing
records which one ordered. Guessing would write fiction into what doubles as a compliance record. The gate
only ever evaluates today, so past rows are never re-read. Reasoning in full at the bottom of 003.

**Line items.** 001 keeps the whole `after_value` payload in a `jsonb` column rather than normalising the
`items` array into an `OrderReportItem` table. Normalising is the better long-term shape, but it is a
larger change than this remediation needs, and nothing currently reads those line items relationally.

## Related finding, not fixed by these migrations

`lib/audit.ts:45` swallows its error:

```ts
if (error) {
    console.error('Failed to write audit log:', error);
}
```

Because order confirmations are written *through* `logAudit` (`app/api/order-reports/route.ts:104`), a
failed write means the UI reports the order as confirmed while no report exists — so the checklist item
never completes and the employee is blocked from clocking out with no way to see why.

Moving order reports onto a real table (001) is the opportunity to make that write **fatal and awaited**,
since it will no longer be "just" an audit record. Worth folding into the step-3 application changes.
