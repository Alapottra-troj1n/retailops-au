-- ============================================================================
-- 069 — Business.timezone from the business's state
-- ============================================================================
--
-- Registration stored `state` and left `timezone` NULL, and nothing in the app
-- set it later, so every business resolved to the fallback Australia/Sydney
-- (lib/timezone-utils.ts). /api/auth/register now writes the state's zone at
-- creation (lib/utils/au-states.ts AU_STATE_TIMEZONES). This deals with the
-- businesses created before that.
--
-- PART 1 runs. It fills NSW, ACT, VIC and TAS businesses. All four keep the
-- same UTC offset as Sydney on every date (same daylight saving rules), so
-- the zone they were already resolving to was right in effect: nothing they
-- see changes, the label just becomes correct.
--
-- PART 2 does NOT run on its own. For a WA, SA, NT or QLD business, setting
-- the real zone changes how its EXISTING data reads. Times typed into the app
-- (roster shifts, manual timesheet edits) were converted to UTC as if they
-- were Sydney times; once the zone is right they show up to 3 hours earlier —
-- a Perth 9:00 shift shows as 6:00 or 7:00. Clock-ins taken from the real
-- clock go the other way and become correct. Decide per business, with its
-- owner, and expect upcoming rostered shifts to need re-entering after the
-- switch.
--
-- Idempotent: only rows whose timezone is NULL or blank are touched.
--
-- Rollback (Part 1):
--   UPDATE "Business" SET timezone = NULL
--    WHERE (timezone, upper(trim(state))) IN (('Australia/Sydney', 'NSW'), ('Australia/Sydney', 'ACT'),
--                                             ('Australia/Melbourne', 'VIC'), ('Australia/Hobart', 'TAS'));
--   (Only if none of those has been set that way deliberately since.)
-- ============================================================================

BEGIN;

-- PART 1 — no visible change. NSW and ACT:
UPDATE "Business"
   SET timezone = 'Australia/Sydney'
 WHERE (timezone IS NULL OR trim(timezone) = '')
   AND upper(trim(state)) IN ('NSW', 'ACT');

-- VIC and TAS keep the same UTC offset as Sydney on every date (same daylight
-- saving rules), so this is also no visible change — only the right label.
UPDATE "Business"
   SET timezone = CASE upper(trim(state))
                      WHEN 'VIC' THEN 'Australia/Melbourne'
                      WHEN 'TAS' THEN 'Australia/Hobart'
                  END
 WHERE (timezone IS NULL OR trim(timezone) = '')
   AND upper(trim(state)) IN ('VIC', 'TAS');

COMMIT;

-- PART 2 — review first. Who is still on the Sydney fallback, and what the
-- switch would move:
--
--   SELECT business_id, business_name, state, created_at
--     FROM "Business"
--    WHERE (timezone IS NULL OR trim(timezone) = '')
--    ORDER BY created_at;
--
-- Then, one business at a time, once its owner has agreed:
--
--   UPDATE "Business"
--      SET timezone = CASE upper(trim(state))
--                         WHEN 'WA'  THEN 'Australia/Perth'
--                         WHEN 'SA'  THEN 'Australia/Adelaide'
--                         WHEN 'NT'  THEN 'Australia/Darwin'
--                         WHEN 'QLD' THEN 'Australia/Brisbane'
--                     END
--    WHERE business_id = '<business_id>'
--      AND (timezone IS NULL OR trim(timezone) = '');
--
-- The app caches each business's timezone for up to an hour
-- (lib/auth.ts getBusinessTimezone), so a change can take that long to show.

-- Verify (expect: no NSW / ACT / VIC / TAS rows):
--   SELECT state, count(*) FROM "Business"
--    WHERE timezone IS NULL OR trim(timezone) = ''
--    GROUP BY state;
