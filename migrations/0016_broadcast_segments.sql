-- A broadcast can go to several segments. segment_id stays the first one (Resend shape);
-- segment_ids holds the full JSON array when there is more than one, NULL otherwise.
ALTER TABLE broadcasts ADD COLUMN segment_ids TEXT;
