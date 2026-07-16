-- Enable real-time replication for Shift, Roster, and ShiftChecklistItem tables in Supabase.
-- Run this in the Supabase SQL Editor.

-- 1. Ensure the supabase_realtime publication exists
-- (This should already exist by default in most Supabase projects)
-- ALTER PUBLICATION supabase_realtime REPLICATE IDENTITY DEFAULT;

-- 2. Add the tables to the real-time publication if they aren't already included
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 
        FROM pg_publication_tables 
        WHERE pubname = 'supabase_realtime' 
          AND schemaname = 'public' 
          AND tablename = 'Shift'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE "Shift";
    END IF;

    IF NOT EXISTS (
        SELECT 1 
        FROM pg_publication_tables 
        WHERE pubname = 'supabase_realtime' 
          AND schemaname = 'public' 
          AND tablename = 'Roster'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE "Roster";
    END IF;

    IF NOT EXISTS (
        SELECT 1 
        FROM pg_publication_tables 
        WHERE pubname = 'supabase_realtime' 
          AND schemaname = 'public' 
          AND tablename = 'ShiftChecklistItem'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE "ShiftChecklistItem";
    END IF;
END $$;
