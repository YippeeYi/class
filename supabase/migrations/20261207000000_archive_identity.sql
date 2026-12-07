-- Keep each installation's physical keys. The local identity ledger supplies every UUID.
alter table public.class_records
  add column archive_id uuid unique,
  add column chapter text not null default 'main' check (chapter in ('main','continuation')),
  add column source_kind text not null default 'paper' check (source_kind in ('paper','digital')),
  add column record_kind text not null default 'entry' check (record_kind in ('entry','date_entry')),
  add column within_day_order integer not null default 0 check (within_day_order >= 0),
  add column title text, add column written_date text, add column source_note text,
  add column annotation text;
alter table public.class_page_messages add column annotation text;
alter table public.class_page_supplements
  add column annotation text, add column event_date text, add column event_time text, add column importance text;

update public.class_records set annotation=raw->>'annotation' where jsonb_typeof(raw->'annotation')='string';
update public.class_page_messages set annotation=raw->>'annotation' where jsonb_typeof(raw->'annotation')='string';
update public.class_page_supplements set
  annotation=case when jsonb_typeof(raw->'annotation')='string' then raw->>'annotation' end,
  event_date=raw->>'date',event_time=raw->>'time',importance=raw->>'importance';

create function public.class_archive_date_valid(value text)
returns boolean language plpgsql immutable strict set search_path=pg_catalog,pg_temp as $$
begin
  if value !~ '^[0-9]{4}(-[0-9]{2}(-[0-9]{2})?)?$' or left(value,4)='0000' then
    return false;
  end if;
  perform left(value || '-01-01',10)::date;
  return true;
exception when invalid_datetime_format or datetime_field_overflow then return false;
end $$;
alter table public.class_records add constraint class_record_archive_dates
check (archive_id is null or (public.class_archive_date_valid(record_date::text) is distinct from false
  and public.class_archive_date_valid(written_date) is distinct from false));

do $$
declare t text;
begin
  foreach t in array array['class_people','class_materials','class_record_pages','class_page_messages','class_page_supplements'] loop
    execute format('alter table public.%I add column archive_id uuid unique',t);
  end loop;
  foreach t in array array['class_records','class_people','class_materials','class_record_pages','class_page_messages','class_page_supplements'] loop
    execute format('alter table public.%I add check (archive_id::text ~ ''^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'')',t);
  end loop;
end $$;
create index class_records_archive_event_position
on public.class_records(record_date,hidden,within_day_order)
where archive_id is not null;

-- The ordered array is the sole paper sequence. The table already grants only administrators access.
alter table public.class_record_pages add column members jsonb not null default '[]' check (jsonb_typeof(members) = 'array');

create table public.class_archive_media (
  id uuid primary key check (id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  logical_name text unique, object_name text not null unique, mime text not null,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  access_scope text not null check (access_scope in ('invite','admin')),
  credits_order integer unique check (credits_order >= 0),
  preview_name text unique, preview_sha256 text,
  check (credits_order is null or access_scope = 'admin'),
  check ((preview_name is null and preview_sha256 is null) or
    (preview_name is not null and preview_sha256 is not null and preview_sha256 ~ '^[0-9a-f]{64}$' and access_scope='admin'))
);
alter table public.class_archive_media enable row level security;
revoke all on public.class_archive_media from public, anon, authenticated;
grant select,insert,update,delete on public.class_archive_media to service_role;

create function public.class_media_readable(wanted text, allow_admin boolean)
returns boolean language sql stable security definer set search_path = public,pg_temp as $$
  select public.has_class_record_access() and exists (
    select 1 from public.class_archive_media m where (m.object_name=wanted or m.preview_name=wanted)
    and (m.access_scope='invite' or (allow_admin and public.has_class_record_admin_access()))
  )
$$;
revoke all on function public.class_media_readable(text,boolean) from public;
grant execute on function public.class_media_readable(text,boolean) to anon, authenticated, service_role;

create function public.get_class_media_location(wanted text)
returns text language sql stable security definer set search_path=public,pg_temp as $$
 select m.object_name from public.class_archive_media m where m.logical_name=wanted
 and public.class_media_readable(m.object_name,true)
$$;
revoke all on function public.get_class_media_location(text) from public;
grant execute on function public.get_class_media_location(text) to anon,authenticated,service_role;

create function public.get_class_scan_preview(wanted text)
returns text language sql stable security definer set search_path=public,pg_temp as $$
 select m.preview_name from public.class_archive_media m where m.object_name=wanted
 and public.has_class_record_access() and public.has_class_record_admin_access()
$$;
revoke all on function public.get_class_scan_preview(text) from public;
grant execute on function public.get_class_scan_preview(text) to anon,authenticated,service_role;

-- Direct Storage reads and signing are available only for catalogued ordinary objects.
-- Sensitive objects are served by the request-authorizing media function.
drop policy if exists classrecord_private_read on storage.objects;
create policy classrecord_private_read on storage.objects for select to anon, authenticated
using (bucket_id='classrecord-private' and public.class_media_readable(name,false));

create function public.get_class_credit_attachments()
returns table(object_name text) language sql stable security definer set search_path=public,pg_temp as $$
  select m.object_name from public.class_archive_media m where m.credits_order is not null
    and public.has_class_record_access() and public.has_class_record_admin_access() order by m.credits_order
$$;
revoke all on function public.get_class_credit_attachments() from public;
grant execute on function public.get_class_credit_attachments() to anon,authenticated,service_role;

create function public.get_class_paper_members(include_hidden boolean default false)
returns table(entity_id uuid,page text,role text,"position" bigint)
language sql stable security definer set search_path=public,pg_temp as $$
  with entities as (
    select archive_id,hidden from public.class_records union all
    select archive_id,hidden from public.class_page_messages union all
    select archive_id,hidden from public.class_page_supplements
  )
  select e.archive_id,p.page,m.value->>'role',row_number() over(partition by p.page order by m.ord)
  from public.class_record_pages p
  cross join lateral jsonb_array_elements(p.members) with ordinality m(value,ord)
  join entities e on e.archive_id=(m.value->>'entity_id')::uuid
  where public.has_class_record_access() and (not e.hidden or include_hidden and public.has_class_record_admin_access())
    and (not p.hidden or include_hidden and public.has_class_record_admin_access())
  order by p.page,m.ord
$$;
revoke all on function public.get_class_paper_members(boolean) from public;
grant execute on function public.get_class_paper_members(boolean) to anon,authenticated,service_role;
create or replace function public.get_class_record_order(include_hidden boolean default false)
returns table(file_name text,page text) language sql stable security definer set search_path=public,pg_temp as $$
  select r.file_name,min(m.page) from public.get_class_paper_members(include_hidden) m
  join public.class_records r on r.archive_id=m.entity_id group by r.file_name
$$;
notify pgrst,'reload schema';

-- Expose public record fields only; physical counters are not a reader-facing identity.
revoke select on public.class_records from anon,authenticated;
grant select (file_name,record_id,record_index,record_date,record_time,author,content,importance,
 hidden,attachments,image_path,annotation,archive_id,chapter,source_kind,record_kind,within_day_order,title,written_date,source_note)
 on public.class_records to anon,authenticated;
revoke select on public.class_people,public.class_materials,public.class_record_pages,
 public.class_page_messages,public.class_page_supplements,public.class_credits_page from anon,authenticated;
grant select (id,archive_id,name,aliases,alias,role,subject,main,bio,avatar_url)
 on public.class_people to anon,authenticated;
grant select (material_id,archive_id,title,content,sort_order) on public.class_materials to anon,authenticated;
grant select (page,start_file,end_file,image_path,hidden,sort_order) on public.class_record_pages to anon,authenticated;
grant select (page,archive_id,hidden,content,author,annotation) on public.class_page_messages to anon,authenticated;
grant select (file_name,archive_id,page,supplement_index,author,content,hidden,annotation,event_date,event_time,importance,sort_order)
 on public.class_page_supplements to anon,authenticated;
grant select (id,title,sections,thanks,original_images,updated_at) on public.class_credits_page to anon,authenticated;
do $$
begin
  if to_regclass('public.class_quotes') is not null then
    execute 'revoke all on public.class_quotes from public,anon,authenticated';
  end if;
end $$;
