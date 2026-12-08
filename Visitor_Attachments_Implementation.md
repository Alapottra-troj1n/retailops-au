# Visitor log — attach photos, AI fills the form

Built 2026-12-08. Uncommitted. **Migration 068 run by the user 2026-12-08.** Not checked in a browser; the AI reading has not been tested live.

## The ask
Add attachments to the visitor log, like the daily sales receipt: the data fills in automatically from the attached photos.

## Owner's decisions (2026-12-08)
- **What gets photographed:** delivery docket / invoice, business card / work order, ID / licence card, and a paper visitor-book page. The AI reads them and fills in the **Record a visitor** form.
- **Keep photos 30 days**, the same as sales receipts and task photos. The typed details are kept.
- **Where:** the Record a visitor form only (owner, manager, staff). Not the self sign-in kiosk.

## How it works
1. In **Record a visitor**, the **Attach photos** strip takes up to 4 photos. The phone's own picker offers camera or library; each photo is downscaled on the device (sales `downscale`).
2. If a reader is configured (`GET /api/visitor-logs/extract` → `configured`), every photo is sent together to `POST /api/visitor-logs/extract` as soon as one is added. A card and a docket for one visit combine into one visitor.
3. The result fills the form: name, company, phone, visitor type, purpose, notes, and the arrival time when written. Only fields it read are changed. A status line says "Filled in from the photo. Check the details" or gives a warning.
4. **Visitor-book page:** every person found shows as a button with their sign-in time. The first is filled in. After **Save visitor**, the form stays open, marks that person recorded (✓), and fills in the next one ("N more from the photo"). Signature and fields reset per person.
5. **Save:** photos are uploaded once (`POST /api/upload/visitor-attachment`) and their paths are reused for every visitor recorded from them. `POST /api/visitor-logs` saves `attachment_paths`. Photos are never stored before Save, so a cancelled form leaves no files.
6. **Visitor details:** a **Photos (N)** row of thumbnails, full size with Previous/Next. After 30 days: "Photos removed after 30 days. The details are kept."

## Privacy
- Private bucket `visitor-attachments`; every view is a 60-second signed URL (`GET /api/visitor-logs/[id]/attachment?i=n`, `visitor_log` read, scoped to the business).
- **ID cards give the name only.** The prompt forbids licence/card numbers, date of birth and address. `normaliseVisitorExtraction` also drops phone, company, purpose and notes for `id_card`, and removes any free text that looks like an ID detail (licence, card no, DOB, born).
- `POST /api/visitor-logs` accepts only paths under the caller's `<business_id>/` folder (`validateAttachmentPaths`: no other business, no URL, no `..`, at most 4).

## Files
| File | What |
|---|---|
| `migrations/068_visitor_attachments.sql` | `VisitorLog.attachment_paths text[] default '{}'` (CHECK ≤ 4), `attachments_purged_at`, partial index for the clean-up, private bucket `visitor-attachments` (JPEG/PNG/WebP, 5MB). |
| `lib/visitor-extract.ts` | **New.** The reader: the same AI as sales (Sonnet 5.5 via OpenRouter → one Opus 5.5 retry → direct Anthropic → stub), tool `record_visitors`, `normaliseVisitorExtraction` (pure), `isVisitorExtractionConfigured`. AU phones: `+61 (0)4…` → `04…`. |
| `app/api/visitor-logs/extract/route.ts` | **New.** GET `configured`; POST reads ≤ 4 photos (multipart `files`), returns `visitors`, `warnings`, `document_kind`. Stores nothing. |
| `app/api/upload/visitor-attachment/route.ts` | **New.** One photo → private bucket under `<business_id>/`, returns the path. Before 068: "needs database migration 068". |
| `app/api/visitor-logs/[id]/attachment/route.ts` | **New.** Signed-URL redirect for photo `i`. |
| `app/api/visitor-logs/route.ts`, `lib/visitor-engine.ts` | Save `attachment_paths`; the column is only sent when there are photos, so recording without photos still works before 068. |
| `lib/visitor-utils.ts` | `MAX_VISITOR_ATTACHMENTS`, `validateAttachmentPaths`. |
| `lib/permissions/modules.ts` | `/api/upload/visitor-attachment` mapped to `visitor_log`, so custom roles with Visitor Log access can attach. |
| `lib/storage.ts`, `types/database.ts` | Bucket name; `attachment_paths`, `attachments_purged_at` on `VisitorLog`. |
| `app/api/cron/cleanup-proofs/route.ts` | Visitor photos older than 30 days (by `created_at`) are removed from the bucket, `attachment_paths = '{}'`, `attachments_purged_at` set. Skipped quietly before 068. |
| `components/visitor/record-visitor-dialog.tsx` | Attach photos strip, auto read, status line, visitor-book picker, upload on Save, stays open for the next person. |
| `components/visitor/visitor-detail-dialog.tsx` | `VisitorPhotos`: thumbnails + full-size viewer, purge note. |
| `lib/__tests__/visitor-extract.test.ts` | 12 tests: docket, supplier without driver, ID name-only, ID details stripped, visitor book lines/times, bad type/kind, unreadable, short phone, stub, path validation. |

Full suite: 113 files, 2093 tests pass; `tsc` clean.

## To do / not verified
- ~~Run migration 068~~ — run by the user 2026-12-08 (SQL editor).
- Real AI reading has not been tested with real photos (docket, card, ID, visitor-book page).
- Not checked in a browser or on a phone.
- The visitor kiosk is unchanged (by decision).
