-- Add optional proof_image_url column to the ShiftChecklistItem table
ALTER TABLE "ShiftChecklistItem" ADD COLUMN proof_image_url TEXT DEFAULT NULL;

-- Add proof_image_required boolean configuration column to Checklist template and Shift item tables
ALTER TABLE "ChecklistTemplateItem" ADD COLUMN proof_image_required BOOLEAN DEFAULT FALSE;
ALTER TABLE "ShiftChecklistItem" ADD COLUMN proof_image_required BOOLEAN DEFAULT FALSE;

-- Ensure the 'checklist_proofs' storage bucket exists and is set to Public
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'checklist_proofs', 
  'checklist_proofs', 
  true, 
  5242880, -- 5MB limit
  ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
)
ON CONFLICT (id) DO UPDATE 
SET public = true,
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp']::text[];

-- Force reload Supabase API schema cache
NOTIFY pgrst, 'reload schema';
