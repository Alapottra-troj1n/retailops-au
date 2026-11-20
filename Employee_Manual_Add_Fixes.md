# Adding employees by hand: fixes (2026-11-20)

A user complained about adding employees manually. The ID clash (fixed 2026-11-15, commit d590396) is live. Supabase logs show **no add attempt reached the database after that fix**, so the complaint was one of the problems below, which stop earlier or affect other people. The exact error text was not available.

| # | Issue | Where | Fix |
|---|---|---|---|
| 1 | Custom roles (and employees with an add-on role) given Staff access passed `requirePermission`, but the **Employee RLS policy only admits owner/manager**. Add failed with "row-level security", edit said "Employee not found", and deactivate/delete failed the same way. | `app/api/employees/route.ts` (POST), `app/api/employees/[id]/route.ts` (PUT before-read; DELETE find, soft and hard delete with cleanup) | For `role === 'custom'` only, these calls use the admin client, and every write is filtered by `business_id`. Owner/manager/plain employee keep their session (a plain employee's self-edit is still scoped by RLS). |
| 2 | `Employee.email` is **unique across all businesses** and case-sensitive. A re-hire (Inactive tab, hidden by default) or a person at another business got "already exists" with nobody visible; "John@" vs "john@" slipped through as two people (2 mixed-case emails in prod). | POST `/api/employees` | New `lib/employee-email.ts` checks case-insensitively **before** any login is created and explains: left → "Open them from the Inactive tab and set Status to Active"; another business → says so without naming anyone; same business → names who. New emails are stored trimmed and lower-case. |
| 3 | Form cramped on phones (two columns at every width). | `app/owner/employees/page.tsx` Add dialog | One column on phones, two from `sm`; tighter padding on phones. |
| 4 | Email without password saved the person as Invited, with no login and no invite sent. | same | Hint under the password field; the success toast says to use **Invite Now** on their row. |
| 5 | Employment Type had a red \* but was not required. | same | Now checked before saving. |
| — | Log noise: 406 from opening the profile of someone with no pay rate. | `[id]` GET | `.maybeSingle()`. |

Not changed: the system-wide unique email (a schema change touching logins); the pay rate stays off the add form (removed on purpose in March and set on the profile).

Tests: `lib/__tests__/account-routes.test.ts` gained 5 (lower-case email, left employee, other business without naming anyone, custom role inserts via admin, owner still via session); its fake database now tags session vs admin calls. 105 test files and 2034 tests pass; tsc is clean; no new lint errors. **Not checked in the browser or on a phone.**
