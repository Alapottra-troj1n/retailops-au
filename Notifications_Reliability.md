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
