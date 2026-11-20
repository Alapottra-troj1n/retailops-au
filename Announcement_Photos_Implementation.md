# Announcement photos (2026-11-20)

Owner's request: attach photos to an announcement, shown with its details.

## What it does
- **Composer** (`components/messages/announcement-composer.tsx`): under **Details** there is a **Photos (optional)** row with up to **4** photos (JPEG, PNG or WebP, 10 MB each). Each photo uploads as soon as it is picked and shows as a thumbnail with an ✕ to remove it. Send/Save reads "Adding photos…" until uploads finish.
  - Editing a **scheduled** announcement: photos can change with everything else.
  - Editing a **sent** one: photos can change along with the type and wording. It is marked Edited, recipients get the "updated" notice ("Open it to see what is new"), and a required acknowledgement resets.
  - When editing, the current photos load from the details. "Add photo" stays disabled until they arrive, and the list is sent only if it was changed (`photosTouched`), so a save can never drop photos that were not loaded yet.
- **Display** (`components/messages/announcement-photos.tsx`): thumbnails under the text (one large, or two per row). Tapping one opens it full size, with previous/next and "n / total". A photo that cannot load shows "Photo unavailable".
  - Shown in the **staff viewer** (`message-viewer.tsx`, opened from the bell) and in the **sender's details sheet** (`announcement-detail.tsx`).

## Server
- **`migrations/066_announcement_photos.sql`** adds `"StaffMessage".photo_paths text[] NOT NULL DEFAULT '{}'` (CHECK ≤ 4) and a **private** bucket `announcement-photos` (10 MB; jpeg/png/webp).
- **`POST /api/messages/photos`** (owner/manager) takes one photo, stores it at `announcement-photos/<business_id>/…`, and returns `{ path, url }` (signed for 1 hour).
- **`POST /api/messages`** and **`PATCH /api/messages/[id]`** take `photo_paths`. On PATCH, leaving it out keeps the photos. `validatePhotoPaths` (`lib/staff-messages-rules.ts`) allows up to 4, only under this business's folder, with no `..`, no duplicates and no junk.
  - Photos taken off in an edit are deleted from storage (best effort).
  - Removing an announcement from the list does **not** delete its photos, because staff keep what they received.
- **`GET /api/messages/[id]`** returns `photos: [{ path, url }]`, each URL signed for 1 hour, to the sender and to recipients. The access rules for the announcement are unchanged.
- `lib/announcement-photos.ts` has `readPhotoPaths`, `signPhotos`, `deleteRemovedPhotos` and the missing-column check.

## Before 066 is run
Announcements work exactly as before: the column is only read on its own and only written when there are photos. Adding a photo returns "Photos on announcements need migration 066…".

## Gaps
- A photo uploaded and then abandoned (composer cancelled) stays in storage, unattached.
- The announcement list does not show a photo count.
- The WhatsApp and ChatGPT assistants cannot attach photos.

## Verification
`lib/__tests__/announcement-photos.test.ts` (10: path rules and the upload route). 105 test files and 2029 tests pass; tsc and eslint are clean. **Not checked in the browser or on a phone.** Migration 066 was run 2026-11-20 via Supabase MCP and verified (column, 4-photo check, private bucket with a 10 MB limit).
