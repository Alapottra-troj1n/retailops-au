# Timesheet Table UX — Implementation Record

2026-11-18, requested by the owner. This applies to the owner and manager Timesheets list on desktop. Phone cards are unchanged apart from the Reopen icon.

## The problems

1. **Notes was the widest column.** It showed two full flag chips plus "+n more", so the row needed a horizontal scroll.
2. **Actions took too much space.** There were three 44px buttons (Edit, Reject, Approve) plus a divider, and no per-row Match roster.
3. **Select all was only in the floating bulk bar,** which only appears after the first tick.
4. **The cards ignored the search box.** They followed the employee filter, status tab and date range, but not the search.

## What changed

| Area | Now |
|---|---|
| Notes | `TimesheetFlagsCompact`: one chip with the most serious flag's icon and label, plus a `+n` count. Below xl it shows icon and count only. Clicking opens a popover listing every flag with its hint. Tone is the wash with its `-fg` text. |
| Times | Rostered and Actual are merged into one **Shift** column: actual on top, "Rostered 09:00 – 17:00" (or "Not rostered") muted underneath. |
| Actions | An **Approve** icon, then a **⋯ More actions** menu with *Edit hours*, *Match roster hours* (new; shows the rostered times, disabled with a reason when there is no rostered shift) and *Reject* (last, separated, danger tone). Approved rows show Reopen (owner) or Locked, icon-only below xl. A manager's own row shows "Owner review" and a menu without Reject. |
| Match roster (one row) | A new `match-roster` confirm says the worked hours are replaced and the pay is recalculated. It then calls the existing `/timesheets/bulk/match-roster` with one id. |
| Select all | A header checkbox in the list table, with a partly-ticked state when only some rows are selected. It covers every selectable row in view: all pages, after filters and search. The bulk bar keeps its Select all only in Calendar view and on phones, where there is no header. |
| Cards | The page lifts the search text (`onSearchChange`). A `searched` list (filters, then search, using `matchesTimesheetSearch`, the same keys as the table) drives the metric cards, the header select-all and the "Overview for … · matching "Sam"" line. Switching to Calendar clears the search. |
| Width | Cell padding is `px-3` below xl (`px-4` from xl). The initials avatar is hidden below xl. |

## Files

- `components/ui/data-table.tsx`: `Column.header?` (desktop header content in place of `label`).
- `components/timesheet/timesheet-table.tsx`: new `RowActions` (Approve plus dropdown); header checkbox (`selectableCount`, `onToggleAll`); `onMatchRoster`; `onSearchChange`; Shift column; `TIMESHEET_SEARCH_KEYS`; `matchesTimesheetSearch`.
- `components/timesheet/timesheet-flags.tsx`: `TimesheetFlagsCompact`.
- `components/timesheet/timesheet-confirm.tsx`: `match-roster` kind.
- `components/timesheet/timesheet-bulk-bar.tsx`: `onSelectAll` is optional.
- `app/owner/timesheets/page.tsx` and `app/manager/timesheets/page.tsx`: identical edits (search state, `searched`, cards, select-all, single match-roster).

## Verified

- tsc is clean. 1,995 tests pass. Lint has the same 7 problems as before, all pre-existing.
- **Screenshots of the real table on a temporary preview route** (since deleted), with a 96px left pad standing in for the sidebar:
  - **1024px:** fits with no horizontal scroll.
  - **1366px:** full labels.
  - **Phone cards:** unchanged.

## Not verified

- The open ⋯ menu and the notes popover (they need interaction).
- The real pages with a login.
- The cards updating while typing a search.
