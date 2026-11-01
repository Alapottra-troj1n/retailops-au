# Mobile Bottom Nav — per-role tabs

Record of how the phone bottom bar (`components/layout/mobile-nav.tsx`) picks its tabs.

## Where it's configured
`MOBILE_BAR_KEYS` in `lib/nav/groups.ts`. The bar has 4 slots plus **More**; the drawer behind More always lists every module.

| Role       | Tabs                                         |
|------------|----------------------------------------------|
| **default** (owner, supervisor, custom) — `DEFAULT_MOBILE_BAR_KEYS` | Dashboard, Roster, Attendance, Task Management (`checklists`) |
| manager    | Dashboard, Employees, Roster, My Shifts      |
| employee   | Dashboard, My Shifts, Attendance, Leave      |

If a role can't reach a default tab (e.g. a custom role without Task Management), that slot is backfilled from the flat sidebar list in order — which can still be Employees.

## Change log
- **2026-11-01** — Owner got a pick list: Dashboard, Attendance, Task Management. Employees removed from the owner bar (still in More).
  `mobileBarItems()` now caps the bar at the pick list's length, so a 3-item list gives 3 tabs + More instead of backfilling the 4th slot from the flat list (which would have put Employees back). Backfill now only replaces picks the role can't reach. Manager/employee unchanged (their lists are already 4).
  Verified: `tsc` clean for the touched files. Not checked on a phone yet.
- **2026-11-01 (later)** — Replaced the owner-only list with `DEFAULT_MOBILE_BAR_KEYS` = Dashboard, Roster, Attendance, Task Management, used by every role without its own entry (owner, supervisor, custom). Supervisor/custom bars changed as a result (previously first 4 of the flat list, which included Employees). `tsc` clean; not checked on a phone.
