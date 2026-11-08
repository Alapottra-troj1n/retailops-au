# Landing page, logout redirect and the installed app's start page

_2026-11-06_

## Sales on the owner's mobile bar
`MOBILE_BAR_KEYS.owner` in lib/nav/groups.ts is now `['dashboard', 'roster', 'attendance', 'sales']`. Task Management moves to More. The Sales tab shows the pending-approval dot.

## Bug: after logout, "/" went to /login
- **Cause:** `PushNotificationManager` is in the root layout, so it runs on every page, including `/`. It calls `useAuth()`, which requests `/api/auth/me`. A signed-out visitor gets a 401, and `redirectIfSignedOut` in lib/api-client.ts sends them to `/login?returnTo=/`.
- **Fix:** a new `isPublicPage()` in lib/api-client.ts covers `/`, login, register, forgot-password, reset-password and pricing. No 401 redirect happens on those pages.
- **Also:** logout in topnav and mobile-nav now uses `window.location.assign("/login")` instead of `router.push`. This drops the client router's cache of signed-in redirects such as "/" → dashboard.

## The installed app never shows the landing page
- public/manifest.json: `start_url` is now `/app`, with `scope: "/"`.
- lib/supabase/middleware.ts sends `/app` to the role's dashboard when signed in, otherwise to `/login`. app/app/page.tsx is a fallback that redirects to /login.
- `app` is added to `RESERVED_SLUGS`, so no custom role can use it as its address. No existing role used it (checked 2026-11-06).
- iOS keeps the start URL from when the app was installed, so existing installs still open `/`. The landing page also has an inline check: in display-mode standalone or `navigator.standalone` it does `location.replace('/login')` before the page draws.

## Tests
- lib/__tests__/public-pages.test.ts
- lib/__tests__/nav-mobile-bar.test.ts (owner bar)
- Full suite: 1867/1867.

## Landing redesign (impeccable, "Paper to phone")
- **Decisions (user):** the page leads with new venue owners; pricing is a /pricing link with no price on the page (the $4 plan is unconfirmed); the headline is "Roster the week. Run the day. All from one app." Colours, Inter and the cards are unchanged; only the structure is new.
- **Structure:** the user picked "Paper to phone" over "Who does what" and "One day at the venue".
  1. Hero: headline, then a paper roster with the My Shifts phone rising over it.
  2. "Pick a piece of paper" tablist: roster, fridge log, takings docket, order notepad, closing checklist. Each shows the paper beside its app screen and three plain facts.
  3. "And the rest of the week": a hairline module list in three groups, not icon cards.
  4. Install section: Safari and Chrome steps.
  5. Closing call to action, then the footer.
- **Files:**
  - app/page.tsx (rewritten).
  - components/landing/paper-and-screens.tsx: paper artefacts drawn in HTML, plus phone screens that use the app's chips and its real staff bottom bar.
  - `.animate-landing-rise` in app/globals.css: translate only, visible from the first frame, no motion under reduced-motion.
- **Kept:** Sign in, Get started, See pricing, the PWA install (usePWA, IosInstallPrompt, PwaInstallBanner), and the inline standalone → /login script.
- **Truth fixes from the finish review:**
  - No supplier-login claim; the app never stores supplier logins.
  - No "award" or "handled for you" wording; it now says weekend and public-holiday rates by state.
  - The sales variance is shown as safe drop against cash sales.
  - "Sample venue: names and figures are illustrative" appears under both stages.
- **Review:** an independent finish reviewer ran two fix rounds and returned **ship**. That covers the scored fixes, not a fresh full-page review. Fixes 1 and 5 were confirmed from the source only, because those tabs weren't active in the captures.
- **Design checks:** the detector found only advisory off-ramp font sizes (11, 13 and 15px, mostly inside the phone mocks). `overused-font=Inter` is ignored in .impeccable/config.json, because Inter is the product's committed typeface.
- **Captures:** .impeccable/review/desktop.png (1440) and mobile.png (true 390 via DevTools emulation; headless Chrome's minimum window is 500px).
- **Not done:** no check on a real device; the installed-app redirect on iOS/Android hasn't been tried on a phone.

2026-11-08: owner phone bar = Dashboard, Roster, Attendance, Tasks (Task Management), Sales + More (owner limit 5).
