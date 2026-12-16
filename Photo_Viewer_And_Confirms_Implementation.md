# Photo viewer, confirm dialogs, task done time (2026-12-16)

Three requests in one session:
1. Every photo view gets Previous / Next, so nobody has to close a photo to open the next one.
2. Deletes, removes, discards and irreversible saves ask first, with the app's own dialog (never the browser's `confirm()`).
3. A ticked task shows the time it was ticked.

Most of it was committed in `b949d1e` (partly done). The rest is uncommitted: the bulk-invite row and break confirms, the timesheet-confirm type fix, and this file.

## 1. Shared photo viewer — `components/ui/photo-viewer.tsx`

- `PhotoViewer({ photos, openAt, onClose, title, onShow })`: Previous / Next buttons, ← → keys, swipe on a phone, "2 of 5", a thumbnail strip to jump, an "Open" link to the full file, and a "Photo unavailable" tile for a broken or purged link. `onShow` fires for each photo looked at.
- `PhotoViewerAt({ photos, src, … })`: for pages that remember the open photo by its URL. It opens on `src` and walks `photos`.
- `taskProofPhotos(items)`: every proof photo of a task list, labelled with the task name.

| Where | What Next walks |
|---|---|
| Sales Entry dialog (`sales-entry-dialog.tsx`) | the entry's receipt photos (they used to open in a new tab) |
| `SalesEntrySummary` (Sales approvals, waiting entry, attendance compact) | the entry's receipts. It owns its viewer, so the `onOpenImage` prop was removed from Summary and Compact |
| Sales day sheet | all of the day's receipts (its own viewer was replaced) |
| Owner/manager attendance drawer, owner/manager checklist audit, manager + employee My Shifts | every task proof photo on the page |
| Employee order page | that order's proof photos |
| Order report detail | all proof photos. This also fixes a comma-joined list that was shown as one broken image |
| Compliance report detail, approvals panel, reports panel | every photo field of that report (`compliancePhotoGallery`). In the approvals panel, a photo reached with Next counts as reviewed |
| Visitor detail, announcement photos | replaced their own viewers |
| Record visitor form, announcement composer | thumbnails now open the viewer (they could not be opened before) |

Leave documents are one file each, so that viewer is unchanged.

## 2. Confirm dialogs — `components/ui/use-confirm.tsx`

`const [confirm, confirmDialog] = useConfirm();` then `if (!(await confirm({ title, description, confirmLabel, variant }))) return;` and render `{confirmDialog}` once. It renders `ConfirmationModal`. Cancel, Esc and a tap outside all count as "no".

Added (owner and manager twins where they exist):
- **Replaced `window.confirm`:** delete draft payroll, delete holiday, bulk-delete products.
- **Payroll:** Approve, Mark paid, Sync to Xero.
- **Timesheet detail dialog:** Approve / Reject / Reopen now use `TimesheetConfirm`, like the table, which they used to bypass. `PendingAction.ts` accepts `gross_pay: null` (edited hours hide the stale gross).
- **Roster:** remove template tasks from a shift, delete a shift task, Save as Draft on a *published* shift (un-publishes it).
- **Task Management (checklists):** remove an ordering category, remove a linked compliance form, delete a shift type, unassign a template from a shift type, Save Categories when it would remove categories.
- **Shifts:** Undo shift request, Decline a request. **Availability:** Reset to default. **Orders:** remove a proof photo.
- **Settings:** disconnect Xero / WhatsApp / ChatGPT, permission matrix Clear, timesheet settings Discard.
- **People:** employee detail Discard, team member Cancel edit (when changed), bulk-invite row remove (only when the row has text).
- **Attendance:** remove a break in Edit session (saved or timed) and in Manual entry (timed).
- **Compliance:** form-runner remove photo (deletes from storage) and remove grid row (with data); form-builder remove field / option / column.
- **Messages:** "Don't send" a scheduled announcement (list + detail); remove a composer photo.
- **Training:** undo sign-off, delete category, remove a quiz question/answer, remove a pack item.
- **Notifications:** Clear read (a single notification still deletes on one tap).
- **Sales Entry:** remove a receipt photo; remove a clerk who has figures or is saved. **Record visitor:** remove a photo.

**Deliberately not added** (frequent, not destructive). The owner confirmed on 2026-12-16 that the current set is enough, so these stay without a confirm:
- ordinary Save / Update in edit forms
- Publish of a single shift
- Send announcement
- the approve buttons in the approvals hub, compliance approvals and sales approvals
- deleting one notification, clearing a signature

**Not built, by the owner's choice (2026-12-16):** a "Discard changes?" warning on closing edit dialogs with unsaved changes. Only the Sales Entry review, the role form and the employee detail page have one; the audit lists the rest.

## 3. Task done time

- `components/shifts/task-completed-by.tsx`: "Done by Alex · 3 Sep, 2:15 pm", in the business timezone (`formatInTimezone`). It also shows when the name is missing, and the time sits in a `<time>` element. Exported `taskTickedAt()`.
- Shown in My Shifts (employee and manager), the roster drawers, and now the owner/manager attendance drawers.
- `use-task-status-mutation.ts`: the optimistic tick sets `completed_at` = now, so the time appears at once. Pending clears it. The refetch brings the server's time and the name.
- The server already stores `completed_at` (`app/api/checklist-items/[id]`). Note: for an employee, re-saving a done task (adding another proof photo) resets `completed_at` to the new time. This was already the case before this work.

## Verification

- `tsc` is clean, and all 113 test files (2093 tests) pass.
- ESLint, compared with the baseline `d9c7ed3`: no new problems on changed lines. The React-compiler rules now report some old lines in edited files (setState in an effect and so on); those lines are untouched.
- Nothing has been checked in a browser or on a phone.
