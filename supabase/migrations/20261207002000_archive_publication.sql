create schema class_archive_internal;
revoke all on schema class_archive_internal from public,anon,authenticated;
grant usage on schema class_archive_internal to service_role;
create table class_archive_internal.patch_receipts (
  id uuid primary key,
  input_sha256 bytea not null,
  journal jsonb not null
);
grant select,insert on class_archive_internal.patch_receipts to service_role;

-- The receipt is committed with the patch so a lost response can be replayed safely.
create function public.apply_class_archive_patch(operation_id uuid, changes jsonb)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  item jsonb; tbl text; pk text; actual jsonb; cols text;
  patch_hash bytea := sha256(convert_to(changes::text,'UTF8'));
  receipt class_archive_internal.patch_receipts%rowtype;
  journal jsonb := '[]';
begin
  if operation_id is null or jsonb_typeof(changes) is distinct from 'array' then
    raise exception 'Invalid archive patch';
  end if;
  perform pg_advisory_xact_lock(49131,701);
  select * into receipt from class_archive_internal.patch_receipts r where r.id=operation_id;
  if found then
    if receipt.input_sha256 is distinct from patch_hash then raise exception 'Archive operation ID reused'; end if;
    return receipt.journal;
  end if;
  for item in select value from jsonb_array_elements(changes) loop
    tbl := item->>'table';
    pk := case tbl when 'class_records' then 'file_name' when 'class_page_supplements' then 'file_name'
      when 'class_record_pages' then 'page' when 'class_page_messages' then 'page'
      when 'class_people' then 'id' when 'class_materials' then 'id' when 'class_archive_media' then 'id'
      when 'class_credits_page' then 'id' when 'class_quiz_questions' then 'id' when 'class_private_assets' then 'asset_key' end;
    if pk is null or not(item ? 'before' and item ? 'after') then raise exception 'Invalid archive patch'; end if;
    execute format('select to_jsonb(t) from public.%I t where %I::text=$1 for update',tbl,pk)
      into actual using item->>'key';
    if coalesce(actual,'null'::jsonb) is distinct from item->'before' then
      raise exception 'Archive changed since review' using errcode='40001';
    end if;
    if item->'after'='null'::jsonb then
      execute format('delete from public.%I where %I::text=$1',tbl,pk) using item->>'key';
    else
      if item->'after'->>pk is distinct from item->>'key' then raise exception 'Archive key mismatch'; end if;
      select string_agg(format('%I',k),',' order by k)
        into cols from jsonb_object_keys(item->'after') k;
      if actual is null then
        execute format('insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I,$1)',tbl,cols,cols,tbl) using item->'after';
      else
        execute format('update public.%I t set (%s)=(select %s from jsonb_populate_record(null::public.%I,$1)) where t.%I::text=$2',tbl,cols,cols,tbl,pk)
          using item->'after',item->>'key';
      end if;
    end if;
    execute format('select to_jsonb(t) from public.%I t where %I::text=$1',tbl,pk) into actual using item->>'key';
    journal := journal || jsonb_build_array(item || jsonb_build_object('after',actual));
  end loop;
  insert into class_archive_internal.patch_receipts values(operation_id,patch_hash,journal);
  return journal;
end $$;
revoke all on function public.apply_class_archive_patch(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.apply_class_archive_patch(uuid,jsonb) to service_role;
notify pgrst,'reload schema';
