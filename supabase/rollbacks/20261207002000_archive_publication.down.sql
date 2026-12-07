-- Disable publication without discarding its recovery journal.
drop function if exists public.apply_class_archive_patch(uuid,jsonb);
notify pgrst,'reload schema';
