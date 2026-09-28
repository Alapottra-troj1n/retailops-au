# Roster fixes: what was wrong and what happens now

Plain-language summary of every roster fix made on 2026-09-28 (details and file locations are in `ROSTER_AUDIT.md`).
**Old = the live site today. New = your local copy, once deployed.**

---

## 1. Shifts and rosters

| Situation | Old (problem) | New (fixed) |
|---|---|---|
| Copying a roster with a night shift (22:00–06:00) | Copy ended **before** it started (broken hours) | Copy ends 06:00 the next morning, correctly |
| Adding a night shift in the shift window | Couldn't save it | Works; shows "(+1 day)" |
| Back-to-back shifts (ends 2pm, next starts 2pm) | Blocked when adding, allowed when copying | Allowed everywhere, same rule |
| Someone on approved annual leave | "Continue anyway" and copying could still roster them | Leave is a hard stop everywhere. Copies skip them and tell you why |
| Copying shifts for a deactivated person | Copied anyway | Skipped, with the reason shown |
| Editing a finished shift | Still editable for ~10 hours after it ended (timezone bug) | Locked right when it ends, by *your* business clock |
| Removing someone from a shift | They were never told | They get a "shift removed" notification |
| Deleting a roster | Said "deleted" even when it failed | Checks every step, gives a clear message if something blocks it |
| Deleting a shift that was part of a swap | Impossible (database error) | Works; the open swap is cancelled first |
| Roster says "draft" but has published shifts | Happened (25 live shifts) | Roster status always follows its shifts |
| Pressing "Publish roster" again | Re-sent notifications to everyone | Only newly published shifts notify |
| Adding a shift in month view | Stretched a weekly roster to the whole month | Roster grows only to that shift's week |
| Unassigned shifts (e.g. after leave approval) | **Invisible** on the roster | Shown in a new **"Open shifts"** row. You can reassign, publish or delete them |
| Shifts of deactivated staff | Invisible | Shown in a row marked "(inactive)" while they hold shifts |
| Started shift with ticked tasks | Could be unpublished and deleted, losing the ticks | Refused, with a message |

## 2. Roster screen (owner, manager, supervisor)

| Situation | Old | New |
|---|---|---|
| Manager adds a clashing shift | Said "Shift created" but nothing saved | Shows the clash with a "Continue anyway" option |
| Phone "Publish 3 shifts" button | Published and notified the **whole** roster | Publishes exactly those 3 |
| Select shifts, change week, delete | Deleted hidden shifts from the other week too | Selection clears when you change week |
| Month view "Publish 40 shifts" | Published only the last week | Publishes exactly the 40 shown |
| After copying a week | Jumped to the wrong week | Goes to the week you copied into |
| "Delete empty roster" | Could appear on a roster that wasn't empty | Only when it truly has no shifts |
| Supervisor view | Showed buttons they can't use, only their own leave | Truly read-only; sees colleagues' leave |
| Times, "today", locked shifts | Used the viewer's computer clock | Uses your business's timezone |
| Available hours (e.g. 9–5) | Ignored; could book 6pm | Warns before booking outside them |
| Public holidays | Not shown | Marked on the day headers |
| Phone day view | No leave or unavailable markers | Shows them |
| Bulk delete result | Always said "already started" | Says the real reason for each skipped shift |

## 3. Shift tasks (checklists)

| Situation | Old | New |
|---|---|---|
| Template added to a shift type | Only brand-new shifts got it | You're asked "Update N upcoming shifts?" |
| Shift given to someone else / swapped | Kept tasks they may not be allowed to do | Tasks re-checked for the new person |
| Shift moved to another day or type | Kept the wrong day's or type's tasks | Tasks updated to match |
| Copying shifts | Copied the old day's tasks exactly | Copy gets tasks right for its own day and person, plus the hand-typed ones |
| A task you deleted by hand | — | Stays deleted; the system remembers |
| Ticked tasks after a reassignment | Looked like the new person did them | Shows "Done by Alex · 3 Sep" |
| "Order Bread" on days bread isn't ordered | Appeared every day (44 of 94 recent order tasks) | Only on the category's order days |
| Renaming an order category | Could lock staff out at clock-out | Tasks follow the rename; clock-out still works |
| Deleting a checklist template | Wiped all its history (2,363 past tasks) | Keeps history; removes only unstarted pending tasks |
| Deleting an order category | Deleted order history too | Archived instead; past orders kept |
| Employee ticking tasks | Could tick next week's tasks, or a colleague's | Only their own shift, around its working time |
| Manager's pre-save checklist on a new shift | Always failed to save | Saves |

## 4. Swaps and transfers

| Situation | Old | New |
|---|---|---|
| An approved or rejected swap | Could be reopened and approved again | Each step works only once |
| Approving an old request | Could move a shift that had since been reassigned | Re-checks owner, timing, leave and clashes first |
| Two people claim the same open shift | Both told "success" | Second person told "already taken" |
| Someone offering a colleague's shift | Custom roles could do it | Only your own shift |
| Offering a shift to someone on leave | Allowed | Refused |
| Cancelling an approved swap | Erased the record | Only pending ones can be cancelled; history is kept |
| Swap times | Checked on the server's clock (~10h off) | Checked on your business clock |

## 5. Timesheets and pay

| Situation | Old | New |
|---|---|---|
| Draft (unpublished) shift | Created "Absent" timesheets | Only published shifts count |
| Split shift (two shifts in one day) | Only the first counted | Both counted |
| Person deactivated mid-week | Last days had no timesheet (**unpaid**) | Timesheets made for days they worked |
| Roster changed after timesheets were made | Timesheets stayed stale | Only the "rostered" numbers update. Worked hours, approvals, rejections, manager corrections and pay are **never** touched |
| Rejected timesheet | Could be reset by a rerun | Protected like approved ones |
| Approval made while timesheets were generating | Could be overwritten | Guarded; approvals always win |
| Generating timesheets for today/future | Allowed ($0 "Absent" rows) | Refused |

## 6. Other areas

| Situation | Old | New |
|---|---|---|
| Deactivating someone | Kept their future shifts and swaps | Future shifts become Open shifts, managers are told, and swaps are cancelled. Shifts they're already working are kept |
| Leave approval | Could take away a shift already being worked | Keeps those; also cancels swaps on released shifts |
| Clock-out reminder for night shifts | Never sent | Sent at the real end time |
| Notification text | Raw dates like "2026-09-07T00:00:00" | "Mon 7 Sep, 09:00–17:00" |
| Notification links | Some 404'd for owners, supervisors and custom roles | Go to pages that exist for each role |
| "Notify managers" switch off | Also hid a manager's **own** swap news | Managers still hear about their own shifts |
| Supplier cut-off reminder | Never fired | Fires before the cut-off if the order isn't done |
| "Order confirmed" time | Shown in UTC (10 hours off) | Shown in your time |
| Order confirmation | Could tick another business's order task (security bug) | Checked against your business and your own shift |
| Dashboard "Next shift" / "Shifts today" | Counted drafts; time was off | Published only, on your clock |
| My Shifts page | Flickered every minute; popup kept reopening | Steady; popup opens once |
| Team profile "Shifts" tab | Showed "(undefined)" and drafts | Same view as the owner's profile |
| Availability | Anyone could edit anyone's; the clash was never reported | Only allowed people; managers told if someone is unavailable on a rostered day |
| "My Shifts" permission | Could manage the whole roster | Only your own shifts |

---

## Database changes already applied (safe for the live site)

- **040:** tasks remember where they came from; hand-made changes are remembered; no duplicate tasks.
- **041:** a shift can't end before it starts; swap-linked shifts can be deleted.
- **042:** deleting an employee keeps their shift history.
- **043:** deleting a shift keeps order records; archived category names can be reused.

## Still waiting on you

1. **Deploy the new code.** The live site still runs the old code. Tasks it attaches before you deploy are kept safely.
2. **Security rules (migration 044, not applied).** This stops staff reading drafts or editing data directly through the database. Recommended: test it on a Supabase branch first. The daily-orders change it needs is already in the code.
3. **Compliance-overdue reminder job (in 042, commented out).** Turning it on starts sending overdue reminders to real staff.
4. **QLD business timezone** is set to Sydney, so it will be an hour off from 4 Oct. It's a settings change for that business.
5. After deploy: optionally apply the commented "OrderReport RESTRICT" step in 043.

Not done on purpose: merging the owner and manager roster pages into one. Both were fixed the same way instead.
