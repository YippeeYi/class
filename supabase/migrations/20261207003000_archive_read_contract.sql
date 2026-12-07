-- The production installation stores record_date as date. Preserve every digit
-- of the source date, with no synthetic month or day.
do $$
declare actual regtype;
begin
  select atttypid::regtype into actual from pg_attribute
    where attrelid='public.class_records'::regclass and attname='record_date' and not attisdropped;
  if actual='date'::regtype then
    alter table public.class_records alter column record_date type text
      using to_char(record_date,'YYYY-MM-DD');
  elsif actual is distinct from 'text'::regtype then
    raise exception 'Unsupported archive event date type: %', actual;
  end if;
end $$;

-- The physical file key is needed by the publisher to update legacy rows in
-- place. The read surface exposes one permanent identity and visible ranks.
create view public.class_archive_records with (security_barrier=true) as
select archive_id, record_date, record_time, author, content, importance, hidden,
  attachments, image_path, annotation, chapter, source_kind, record_kind, title,
  written_date, source_note,
  row_number() over (
    partition by record_date,hidden order by within_day_order,archive_id
  ) as visible_order
from public.class_records
where archive_id is not null and public.has_class_record_access()
  and (not hidden or public.has_class_record_admin_access());
revoke all on public.class_archive_records from public,anon,authenticated;
grant select on public.class_archive_records to anon,authenticated,service_role;

create view public.class_archive_supplements with (security_barrier=true) as
select archive_id,page,author,content,hidden,annotation,event_date,event_time,importance,
  row_number() over (partition by page,hidden order by sort_order,archive_id) as visible_order
from public.class_page_supplements
where archive_id is not null and public.has_class_record_access()
  and (not hidden or public.has_class_record_admin_access());
revoke all on public.class_archive_supplements from public,anon,authenticated;
grant select on public.class_archive_supplements to anon,authenticated,service_role;

create function public.get_class_archive_complete_order()
returns table(archive_id uuid, editorial_order integer)
language sql stable security definer set search_path=public,pg_temp as $$
  select r.archive_id,r.within_day_order from public.class_records r
  where r.archive_id is not null and public.has_class_record_access()
    and public.has_class_record_admin_access()
$$;
revoke all on function public.get_class_archive_complete_order() from public,anon,authenticated;
grant execute on function public.get_class_archive_complete_order() to anon,authenticated;

-- Keep historical filenames resolvable one at a time, and only for a record
-- visible in the chosen scope. The retired display identifiers are not read.
create function public.resolve_class_archive_file(wanted text, include_hidden boolean default false)
returns uuid language sql stable security definer set search_path=public,pg_temp as $$
  select r.archive_id from public.class_records r
  where wanted ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]+(\.json)?$'
    and r.file_name=regexp_replace(wanted,'\.json$','')||'.json'
    and include_hidden and public.has_class_record_access() and public.has_class_record_admin_access()
$$;
revoke all on function public.resolve_class_archive_file(text,boolean) from public;
grant execute on function public.resolve_class_archive_file(text,boolean) to anon,authenticated;

revoke select on public.class_records from public,anon,authenticated;
revoke select on public.class_page_supplements from public,anon,authenticated;
do $$
declare target text; fields text;
begin
  foreach target in array array['class_records','class_page_supplements'] loop
    select string_agg(quote_ident(attname),',') into fields from pg_attribute
      where attrelid=format('public.%I',target)::regclass and attnum>0 and not attisdropped;
    execute format('revoke select (%s) on public.%I from public,anon,authenticated',fields,target);
  end loop;
end $$;
revoke execute on function public.get_class_record_order(boolean) from public,anon,authenticated;
revoke execute on function public.class_visible_projection(text,jsonb) from public,anon,authenticated;

-- Existing files and receipts remain available for controlled recovery.
-- Freeze the old direct REST publisher and its previous patch entry point.
alter function public.apply_class_archive_patch(uuid,jsonb) set schema class_archive_internal;
revoke execute on function class_archive_internal.apply_class_archive_patch(uuid,jsonb) from public,anon,authenticated,service_role;

create function public.apply_class_archive_patch_v2(operation_id uuid, changes jsonb)
returns jsonb language sql volatile security definer set search_path=pg_catalog,pg_temp as $$
  select class_archive_internal.apply_class_archive_patch(operation_id,changes)
$$;
revoke all on function public.apply_class_archive_patch_v2(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.apply_class_archive_patch_v2(uuid,jsonb) to service_role;

do $$
declare target text;
begin
  foreach target in array array['class_archive_media','class_records','class_people','class_record_pages',
      'class_page_messages','class_page_supplements','class_materials','class_quiz_questions','class_private_assets','class_credits_page'] loop
    execute format('revoke insert,update,delete,truncate on public.%I from public,anon,authenticated,service_role',target);
  end loop;
end $$;

create function public.get_class_archive_write_contract()
returns jsonb language sql stable security definer set search_path=pg_catalog,pg_temp as $$
  select jsonb_build_object(
    'version',2,
    'date_type',(select format_type(a.atttypid,a.atttypmod) from pg_attribute a
      where a.attrelid='public.class_records'::regclass and a.attname='record_date' and not a.attisdropped),
    'file_name_unique',exists(select 1 from pg_constraint c join pg_attribute a
      on a.attrelid=c.conrelid and c.conkey=array[a.attnum]
      where c.conrelid='public.class_records'::regclass and c.contype in ('p','u') and a.attname='file_name'),
    'uuid_unique',exists(select 1 from pg_constraint c join pg_attribute a
      on a.attrelid=c.conrelid and c.conkey=array[a.attnum]
      where c.conrelid='public.class_records'::regclass and c.contype in ('p','u') and a.attname='archive_id'),
    'dates_checked',exists(select 1 from pg_constraint c
      where c.conrelid='public.class_records'::regclass and c.convalidated and c.conname='class_record_archive_dates'
        and pg_get_constraintdef(c.oid) like '%class_archive_date_valid%'),
    'legacy_writes_blocked', not exists (
      select 1 from unnest(array['class_archive_media','class_records','class_people','class_record_pages',
        'class_page_messages','class_page_supplements','class_materials','class_quiz_questions',
        'class_private_assets','class_credits_page']) target
      where has_table_privilege('service_role',format('public.%I',target),'INSERT, UPDATE, DELETE, TRUNCATE')
        or has_any_column_privilege('service_role',format('public.%I',target),'INSERT, UPDATE')
    ),
    'reader_ready',to_regclass('public.class_archive_records') is not null
      and to_regclass('public.class_archive_supplements') is not null
      and not exists (
        select 1 from unnest(array['anon','authenticated']) reader
        where has_any_column_privilege(reader,'public.class_records','SELECT')
          or has_any_column_privilege(reader,'public.class_page_supplements','SELECT')
          or has_function_privilege(reader,'public.get_class_record_order(boolean)','EXECUTE')
      )
  )
$$;
revoke all on function public.get_class_archive_write_contract() from public,anon,authenticated;
grant execute on function public.get_class_archive_write_contract() to service_role;

do $$
declare contract jsonb := public.get_class_archive_write_contract();
begin
  if not coalesce((contract->>'reader_ready')::boolean,false)
    or not coalesce((contract->>'legacy_writes_blocked')::boolean,false)
    or has_function_privilege('service_role','class_archive_internal.apply_class_archive_patch(uuid,jsonb)','EXECUTE')
  then
    raise exception 'An inherited archive read or legacy write grant remains';
  end if;
end $$;
notify pgrst,'reload schema';
