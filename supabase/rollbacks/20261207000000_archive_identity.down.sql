-- Application rollback is non-destructive: retain UUIDs, new records, ordering and private media.
-- Restore the previous reader with its legacy file_name compatibility RPC. Do not restore the
-- historical broad Storage allowlist. Resume publication only after reconciling the private ledger.
revoke insert,update,delete on public.class_archive_media from service_role;
notify pgrst,'reload schema';
