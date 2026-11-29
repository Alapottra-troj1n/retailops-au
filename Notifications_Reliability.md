# Push notifications & instant task marking — fix record (2026-11-05)

Reported: some actions sometimes sent no push; marking a shift task Done / Not Done / N/A took a while to show.

## Why pushes went missing (causes found)

1. **No signed-in user → no notification at all.** `createNotification` fell back to the caller's cookie client. On the kiosk, in crons and in webhooks there is no session, so the insert into `notifications` was refused by RLS and the function returned **before sending any push**. Confirmed case: the kiosk "Clock-out blocked / checklist" reminder (`notifyChecklistStatus` passed no client).
2. **Fire-and-forget sends.** Clock-out-blocked alerts in `/api/attendance/kiosk` and `/api/attendance/me` (sales entry required, checklist blocked, orders blocked) were started with `.catch()` and not awaited. On Vercel the function is frozen when the response is sent, so they sometimes never went out.
3. **Renewed subscriptions were lost.** `sw.js` had no `pushsubscriptionchange` handler. When a browser rotated its endpoint, the server kept the dead one, got a 410, deleted it, and the device received nothing until Enable was pressed again.
4. **Key-mismatched subscriptions were never repaired.** The load-time sync re-posted whatever subscription existed, even one made under a different VAPID key, which the push service refuses for ever.
5. **Normal urgency.** Android in Doze may hold `normal` pushes for a long time.
6. **Shared devices.** A phone kept the previous user's subscription after logout, so that user's alerts went to the next person's phone.

## What changed

| File | Change |
|---|---|
| `lib/notifications.ts` | `createNotification` **always uses the admin client** (the `supabaseClient` param is ignored but kept for compatibility). One `User` read per call: drops recipients from another business (logged) and gives each recipient's role for the push link (it was one query per recipient). |
| `lib/push-notifications.ts` | `urgency: 'high'`, `TTL: 1 day`, 10 s timeout. **One retry** on 429/5xx/network. Deletes the subscription on 404/410 (awaited). **Not on 403**: that is our key problem, and deleting would wipe every device after one bad deploy. |
| `lib/after-response.ts` (new) | `afterResponse(label, work)` wraps Next's `after()`: the response leaves at once and Vercel keeps the function alive until the work is done. Outside a request it just awaits. Never throws. |
| `app/api/attendance/kiosk/route.ts`, `app/api/attendance/me/route.ts` | All notification sends (clock event to owners, clock-out-blocked alerts, kiosk clock-in reminders) go through `afterResponse`: reliable, and the kiosk answers faster. |
| `app/api/shift/[id]/checklist/[itemId]/route.ts` | The owner alert for Not Done / N/A is sent in `afterResponse`, so the employee's tap returns at once. |
| `app/api/notifications/subscribe/route.ts` | POST: the device is taken over by the signed-in user (other users' rows for that endpoint are deleted), and `previous_endpoint` is removed. **New DELETE** `{endpoint}` releases the device on logout. |
| `components/push-notification-manager.tsx` | The sync re-subscribes when the saved subscription was made with a different VAPID key (`subscribedWithKey`). It re-syncs when the app returns to the foreground (at most every 10 min). `releasePushSubscription()` is exported. |
| `components/layout/mobile-nav.tsx`, `topnav.tsx` | Call `releasePushSubscription()` before `/api/auth/logout`. |
| `public/sw.js` | `pushsubscriptionchange` handler (re-subscribe with the same key, POST it with the old endpoint). Notification click focuses an open app window and navigates it to the link, instead of opening a new window. Cache bumped to v3 so the new worker installs. |

**Rule for new code:** never start a notification without awaiting it. Use `await createNotification(...)`, or `await afterResponse('label', () => notify…(...))` when the response must be fast.

## Instant task marking

- New `components/shifts/use-task-status-mutation.ts`, used by **My Shifts for employees and managers** (`app/employee/shifts/page.tsx`, `app/manager/shifts/page.tsx`). The change is written into the cache on tap: the shift's checklist **and** the task counts in every My Shifts list. It rolls back with the server's message on refusal, and refetches quietly only after the last of several quick taps.
- The "Task updated" success toast is gone; the button changing is the confirmation. Errors still toast.
- The roster pages already updated optimistically and are unchanged.

## Verification

- `lib/__tests__/push-delivery.test.ts` (5 tests): high urgency and TTL, retry on 503, delete on 410, keep on 403, and `createNotification` working with no session while dropping an outside-business recipient.
- Full suite: 86 files pass; tsc clean.
- Live data (read only, 2026-11-05): 79 subscriptions for 18 users (FCM 53, Apple 16, Windows 10), no endpoint shared between users. Both VAPID keys are set locally.
- **Not tested on real devices:** no push was sent to staff. To check, enable notifications on a phone, block a clock-out on the kiosk, and mark a task Not Done as an employee; the owner should get the push.
- The `pushsubscriptionchange` handler cannot be triggered on demand; it relies on the browser.
- Vercel must have the same `NEXT_PUBLIC_VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` as the keys the devices subscribed with. If the keys ever change, devices now re-subscribe by themselves on next open.

---

# Roster publish: "some staff get no notification" (2026-11-29, Genesis Prime)

## What was found (live data, read only)

- The publish itself is fine. The 30 Nov – 6 Dec roster was published 29 Nov 20:50 AEDT: 19 shifts, 19 "New Shift Assigned" notifications saved, one per shift, for all 7 rostered people. No push was rejected as expired at that moment.
- The people who got nothing on their phone have **no device registered**: Wenuka, Walid and Hayden (0 devices). Devendar and Zarif each have one iPhone registration first saved 25 Aug; the row's date is not refreshed on re-sync, so whether it is still alive cannot be told from the database.
- Why no device: an employee's only way to turn notifications on was one toast after sign-in. "Later" hid it for good (`push_prompt_dismissed`), an iPhone opened in Safari rather than from the Home Screen never showed it (no push support there), and employees have no Settings page (the Enable card is on owner and manager Settings only).
- The roster toast said "19 employees notified" for 19 shifts, and counted people with no device as notified.

## What changed

| File | Change |
|---|---|
| `components/push-enable-banner.tsx` (new) | Standing banner at the top of every app page while the device is not getting notifications: "Turn on notifications" button, a "blocked in settings" message, or the iPhone "Add to Home Screen" steps. "Not now" hides it for 7 days, never for good. Shown on phones, in the installed app, and to every non-owner/manager role. |
| `components/layout/dashboard-layout.tsx` | Renders the banner above the page content. |
| `components/push-notification-manager.tsx` | The sign-in toast is now only for owners/managers on a computer (the banner covers the rest). Fires `push-subscription-changed` so the banner hides once subscribed. |
| `lib/push-notifications.ts` | `staffWithoutPushDevice(businessId, employeeIds)`: names of staff with no login or no device. |
| `lib/shift-actions.ts` | `publishShifts` returns `notifiedEmployeeCount` and `noDevice` (also in the message the WhatsApp assistant reads back). |
| `app/owner/roster/page.tsx`, `app/manager/roster/page.tsx` | Toast counts people, not shifts, and a warning names the staff who got no phone alert. |

## Follow-up, same day: one alert per person

| File | Change |
|---|---|
| `lib/notifications.ts` | New `notifyShiftsPublished(shiftIds, db?)`. **One notification per person per publish** ("You have 5 new shifts: Mon 30 Nov (07:45–14:00), … and 1 more"; a single shift keeps the old wording). Returns `{ employeeCount, noDevice }`; `noDevice` names people with no login or no device (not people who switched "new shift" notifications off). |
| `lib/shift-actions.ts` (`publishShifts`), `app/api/rosters/[id]/publish/route.ts` | Use it. Reply adds `notifiedEmployeeCount` and `noDevice`. |
| `lib/push-notifications.ts` | `staffWithoutPushDevice` removed again (folded into the function above). |
| Owner + manager roster pages | Warning toast "No phone alert for …" naming them. |
| `lib/__tests__/publish-grouped-notify.test.ts` (new, 3 tests) | Grouping and order, no-device names, opted-out people not reported. |

Unchanged: publishing ONE shift from the shift dialog, and `/api/shift/[id]/notify`, still use `notifyShiftPublished`.

**Email fallback: built, then removed the same day at the owner's request.** Resend has no verified domain (the key works, but `RESEND_FROM` on `vercel.app` is refused with 403, and no domain can be verified there). Staff with no device are not emailed. To bring it back, a domain the business owns must first be verified in Resend.

## To check

- Not tested on a real phone or in a browser.
- Staff with no device should open the app once and tap "Turn on notifications" (iPhone: from the Home Screen icon).

# Roster toolbar overlap on a laptop (2026-11-29)

The search / role filter / hours block was `flex-1 min-w-0`, so on a laptop it was squeezed to almost nothing and its contents spilled under the "N drafts" badge and the Copy / Delete / Publish buttons. It is now `min-w-max` (never narrower than its contents), so the status group drops to its own right-aligned row when there is no room, and that group's buttons may wrap (`flex-wrap justify-end`, `max-w-full`). Both roster pages. Not checked in a browser.
