# Manual test: shift tasks following shift changes

Compare the **old behaviour (LIVE site)** with the **fixed behaviour (LOCAL, `npm run dev`)**.
Background: `ROSTER_AUDIT.md` §8.

---

## ⚠️ Read first: LOCAL and LIVE share ONE database

Your `.env.local` points to the same Supabase project as the live site (`jsxubnxztsliylrdklrc`).
That means:

1. **Anything you do locally changes real data**, and the live site will show it straight away.
2. **Test only in a test business.** Do NOT use Genesis Prime Pty Ltd or Icecream. They have real staff and
   real upcoming shifts. Use a business you own for testing (for example Cinamon or Arong). It needs one
   **manager** login and one **employee** login.
3. **Keep test shifts as DRAFT.** Never press Publish or Notify, so no one gets notifications.
4. **Put test shifts 4 or more weeks ahead**, so they haven't started (started shifts are deliberately left alone).
5. **Migration 040 must be applied before the local test.** The fixed code writes a new column
   (`ShiftChecklistItem.attach_source`), and local saves will fail without it. The migration only adds a column
   and repairs missing links, so the old live code keeps working unchanged.
6. **Run each test on LIVE first, then on LOCAL, using a new shift.** A live test leaves its shift changed, so
   don't reuse it for the local run.

---

## Step 0: One-time setup (in the test business, on either site)

Log in as the **owner** of the test business.

**A. Templates** (Task Management / Checklists page):

| Template name | Category | Task inside it |
|---|---|---|
| `TEST Daily` | Daily | `TEST open the doors` |
| `TEST Monday` | Weekly, day = **Monday** | `TEST check storage` |
| `TEST Extra` | Daily | `TEST deep clean` |

**B. Assign to a shift type:** give **Morning** the template `TEST Monday`. Don't assign `TEST Daily` or `TEST Extra` yet.

**C. Order category (only for tests 5 and 10):** in Order Guide, create category `TEST Meat` with
responsible role **Manager**. Create an **Ordering** template `TEST Orders` that uses only `TEST Meat`.

**D. People:** note one **manager** (call them *Alex*) and one **employee** (call them *Sam*) in the test business.

**E. Dates:** pick a **Monday at least 4 weeks ahead**, e.g. `Mon 2 Nov`. Its Wednesday is `4 Nov`, Thursday `5 Nov`.

---

## Test 1: Assigning a template to a shift type

*Example: the owner adds "TEST Daily" to Morning shifts after next month's roster already exists.*

1. Create a **Morning** draft shift for Sam on the Monday. Open it and look at its **Tasks** tab. It shows `TEST check storage`.
2. Go to Checklists → assign `TEST Daily` to **Morning**.
3. Go back to the roster and open the same shift's Tasks tab.

| | What you see |
|---|---|
| **LIVE (old)** ❌ | No message. The shift still has only `TEST check storage`. `TEST open the doors` never arrives. |
| **LOCAL (fixed)** ✅ | A message pops up: *"Morning template added — Update N upcoming Morning shifts now?"* Click **Update**. You get *"Updated N shift(s): … added"*, and the shift now also has `TEST open the doors`. |

> Clicking **Update** changes every upcoming Morning shift in **this business only**. That's why the test business matters.

---

## Test 2: Removing a template from a shift type

1. Use the shift from Test 1 on LOCAL (it has both tasks). Tick `TEST open the doors` as done on **one** shift, and leave it pending on another Morning shift.
2. Checklists → **remove** `TEST Daily` from Morning.

| | What you see |
|---|---|
| **LIVE (old)** ❌ | `TEST open the doors` stays on every upcoming Morning shift. |
| **LOCAL (fixed)** ✅ | Prompt *"Update N upcoming Morning shifts?"* → **Update**. The **pending** `TEST open the doors` disappears. The one you **ticked stays**, showing *"Done by <you> · <date>"*. |

---

## Test 3: Moving a shift to another day

*Example: "TEST check storage" happens on Mondays only.*

1. Create a **Morning** draft shift on the **Monday**. Its tasks include `TEST check storage`.
2. Drag the shift to **Wednesday** (or edit its date).
3. Open the Tasks tab.

| | What you see |
|---|---|
| **LIVE (old)** ❌ | Wednesday shift still has `TEST check storage` (wrong day). |
| **LOCAL (fixed)** ✅ | Toast *"Shift moved — Tasks updated to match: 1 task removed."* The Monday task is gone. Drag it **back to Monday**: toast says *1 task added* and the task returns. |

---

## Test 4: Changing the shift type

1. Assign `TEST Extra` to the **Closing** type (Checklists page).
2. Create a **Morning** draft shift on the Monday (has `TEST check storage`).
3. Edit the shift and change the type to **Closing** → Save.

| | What you see |
|---|---|
| **LIVE (old)** ❌ | Still shows the Morning task, and `TEST deep clean` never arrives. |
| **LOCAL (fixed)** ✅ | Toast *"1 task added, 1 task removed"*. Now shows `TEST deep clean` only. |

---

## Test 5: Giving a shift to someone else (role check)

*Example: a shift with a manager-only order task moves from a manager to an employee.*

Needs setup C. Assign `TEST Orders` to the **Morning** type.

1. Create a **Morning** draft shift for **Alex (manager)** on the Monday. Tasks include `Order TEST Meat`.
2. Edit the shift → change the employee to **Sam (employee)** → Save.

| | What you see |
|---|---|
| **LIVE (old)** ❌ | Sam's shift still has `Order TEST Meat`, a task Sam isn't allowed to do. Sam could be blocked at clock-out. |
| **LOCAL (fixed)** ✅ | Toast *"1 task removed"*. `Order TEST Meat` is gone. Change it back to Alex and the task comes back. |

---

## Test 6: Ticked tasks after a change of person

1. Create a **Morning** draft shift for Alex (with `TEST Daily` assigned to Morning, so it has `TEST open the doors`).
2. Tick `TEST open the doors` as **done**.
3. Reassign the shift to **Sam**.

| | What you see |
|---|---|
| **LIVE (old)** ❌ | Task shows as done with no indication of who did it, so it looks like Sam did it. |
| **LOCAL (fixed)** ✅ | Task stays done and shows **"Done by <name> · <date>"**. It is **not** removed or reset. |

---

## Test 7: Copying a shift to another day

1. Create a **Morning** draft shift on the **Monday** (has `TEST check storage`).
2. Add a hand-typed task to it: `TEST call the plumber` (Tasks tab → add task).
3. Select the shift → **Copy to…** → the **Thursday** of the same week (make sure "copy tasks" is ticked).
4. Open the Thursday copy's tasks.

| | What you see |
|---|---|
| **LIVE (old)** ❌ | The copy has `TEST check storage` (Monday-only, now on a Thursday) + `TEST call the plumber`. |
| **LOCAL (fixed)** ✅ | The copy has `TEST call the plumber` but **not** `TEST check storage`. All copied tasks are **pending**, even if they were ticked on the original. |

Extra check (LOCAL): copy again with **"copy tasks" unticked**. The copy still gets its Morning default tasks,
but **not** `TEST call the plumber`.

---

## Test 8: A template attached to just one shift

1. Create a **Morning** draft shift on the Monday.
2. In its Tasks tab, use **Assign template** → `TEST Extra` (this one isn't a Morning default).
3. Drag the shift to **Tuesday**, then change the employee.

| | What you see |
|---|---|
| **LIVE (old)** | `TEST deep clean` stays (fine), but nothing else is re-checked either. |
| **LOCAL (fixed)** ✅ | `TEST deep clean` **stays** through both changes, because it was added by hand. Only default tasks are adjusted. |

---

## Test 9: Manager page — checklist built before saving a new shift

Log in as the **manager** (the manager roster page, not the owner's).

1. Click **Add shift**, fill it in, open the **Checklist** tab **before saving**.
2. Add a hand-typed task `TEST pre-save task` and assign template `TEST Extra`.
3. Save as **Draft**. Open the new shift's Tasks tab.

| | What you see |
|---|---|
| **LIVE (old)** ❌ | Toast *"Shift created, but checklist save failed …"*, and both tasks are missing. |
| **LOCAL (fixed)** ✅ | Toast *"Shift created with custom checklist"*. `TEST pre-save task` and `TEST deep clean` are both there. |

---

## Test 10: Renaming an order category (clock-out lock-out)

Needs setup C. Use a shift that is **today** in the test business, with Sam logged in on a phone or second browser.

1. As manager, create a shift for Sam **today**. In its Tasks tab, **Assign template** → `TEST Orders` (manual attach).
2. Rename the category `TEST Meat` → `TEST Meat 2`.
3. As Sam, open the shift's tasks and try to tick `Order TEST Meat`.

| | What you see |
|---|---|
| **LIVE (old)** ❌ | Error: *"This ordering task is not linked to an order category…"*. Sam is stuck and cannot clock out. |
| **LOCAL (fixed)** ✅ | The task is still recognised. Sam is told to complete the order first (normal behaviour), and after the order is submitted the tick works. |

Rename the category back afterwards.

---

## Test 11: Employee dashboard updates by itself

1. Open **two browser windows**: window 1 = Sam's **employee dashboard**, window 2 = manager's roster.
2. In window 2, reassign Sam's next shift to Alex (or add a task to it).
3. Watch window 1 **without refreshing**.

| | What you see |
|---|---|
| **LIVE (old)** ❌ | Sam's dashboard still shows the shift or the old task count until the page is reloaded. |
| **LOCAL (fixed)** ✅ | Within a second or two the shift disappears (or the task count changes). |

> Because both sites share the database, the change can come from either site. What matters is which site
> Sam's dashboard is open on.

---

## Test 12: A task you deleted stays deleted

1. Create a **Morning** draft shift on the Monday (it gets `TEST check storage`).
2. In its Tasks tab, **delete** `TEST check storage`.
3. Change the shift's employee (or drag it to next Monday).

| | What you see |
|---|---|
| **LIVE (old)** | Stays deleted, because the old code never re-checks tasks at all. |
| **LOCAL (fixed)** ✅ | Stays deleted. The re-sync remembers you removed it. Re-attaching the template by hand brings it back. |

---

## Test 13: A custom-role or supervisor editor doesn't strip a manager's tasks

Needs setup C and a user with a **custom role** that can edit the roster.

1. Create a **Morning** draft shift for **Alex (manager)**. It has `Order TEST Meat`.
2. Log in as the custom-role user and drag that shift to another day.

| | What you see |
|---|---|
| **LIVE (old)** | Nothing changes (old code never re-checks). |
| **LOCAL (fixed)** ✅ | `Order TEST Meat` **stays**, because Alex is still a manager. |

---

## Cleanup (important — shared database)

In the test business:
1. Delete all TEST shifts you created.
2. Checklists: remove `TEST …` templates from every shift type, then delete the templates.
3. Order Guide: delete or archive the `TEST Meat` category.

---

## Quick result sheet

| # | Test | LIVE (old) shows issue? | LOCAL (fixed) works? |
|---|---|---|---|
| 1 | Assign template to type | ☐ | ☐ |
| 2 | Remove template from type | ☐ | ☐ |
| 3 | Move shift to another day | ☐ | ☐ |
| 4 | Change shift type | ☐ | ☐ |
| 5 | Reassign — role check | ☐ | ☐ |
| 6 | Ticked tasks show "Done by" | ☐ | ☐ |
| 7 | Copy to another day | ☐ | ☐ |
| 8 | Hand-attached template kept | ☐ | ☐ |
| 9 | Manager pre-save checklist | ☐ | ☐ |
| 10 | Category rename at clock-out | ☐ | ☐ |
| 11 | Dashboard live update | ☐ | ☐ |
| 12 | Deleted task stays deleted | – | ☐ |
| 13 | Custom-role edit keeps manager tasks | – | ☐ |
