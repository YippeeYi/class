-- Preserve partial dates, protected reader and the old-publisher freeze.
-- Content recovery uses a verified inverse receipt before disabling writes.
revoke execute on function public.apply_class_archive_patch_v2(uuid,jsonb) from service_role;
notify pgrst,'reload schema';
