alter table public.class_data_version add column full_revision bigint;
update public.class_data_version set full_revision=revision;
alter table public.class_data_version alter column full_revision set not null;
create function public.class_visible_projection(t text, r jsonb) returns jsonb
language sql stable set search_path=public,pg_temp as $$
  select case
    when r is null or r->>'hidden'='true' or t='class_quiz_questions'
      or (t='class_archive_media' and r->>'access_scope'='admin') then null
    when t='class_record_pages' then (
      select jsonb_agg(jsonb_build_array(r->>'page', e.id, m.value->>'role') order by m.ord)
      from jsonb_array_elements(r->'members') with ordinality m(value,ord)
      join (select archive_id as id from public.class_records where not hidden union all
            select archive_id from public.class_page_messages where not hidden union all
            select archive_id from public.class_page_supplements where not hidden) e
        on e.id=(m.value->>'entity_id')::uuid)
    else (
      select jsonb_object_agg(field.key,field.value)
      from jsonb_each(r) field
      where field.key=any(case t
        when 'class_records' then array['file_name','archive_id','record_id','record_index','record_date','record_time',
          'author','content','importance','hidden','attachments','image_path','annotation','chapter','source_kind',
          'record_kind','within_day_order','title','written_date','source_note']
        when 'class_people' then array['id','archive_id','name','aliases','alias','role','subject','main','bio','avatar_url']
        when 'class_page_messages' then array['page','archive_id','hidden','content','author','annotation']
        when 'class_page_supplements' then array['file_name','archive_id','page','supplement_index','author','content',
          'hidden','annotation','event_date','event_time','importance','sort_order']
        when 'class_materials' then array['material_id','archive_id','title','content','sort_order']
        when 'class_credits_page' then array['id','title','sections','thanks','original_images']
        when 'class_private_assets' then array['asset_key','width','height']
        when 'class_archive_media' then array['object_name','logical_name','access_scope','sha256']
        else array[]::text[] end
      )
    ) end
$$;
create function public.bump_class_scoped_revision() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $$
declare a jsonb := to_jsonb(old); b jsonb := to_jsonb(new);
begin
  if a is distinct from b then
    update public.class_data_version set full_revision=full_revision+1,revision=revision+
      (public.class_visible_projection(tg_table_name,a) is distinct from public.class_visible_projection(tg_table_name,b))::int
    where singleton;
  end if;
  return null;
end $$;
revoke all on function public.bump_class_scoped_revision() from public,anon,authenticated;
-- Publication uses row changes. Prevent TRUNCATE from silently bypassing visibility/version semantics.
create function public.class_archive_no_truncate() returns trigger language plpgsql as $$
begin raise exception 'Use row deletes to preserve archive revisions'; end $$;
do $$
declare t text;
begin
  foreach t in array array['class_records','class_people','class_record_pages','class_page_messages',
    'class_page_supplements','class_materials','class_quiz_questions','class_credits_page','class_private_assets','class_archive_media'] loop
    execute format('drop trigger if exists business_data_changed on public.%I',t);
    execute format('create trigger business_data_changed after insert or update or delete on public.%I for each row execute function public.bump_class_scoped_revision()',t);
    execute format('create trigger archive_no_truncate before truncate on public.%I for each statement execute function public.class_archive_no_truncate()',t);
  end loop;
end $$;
create function public.get_class_full_version() returns text language sql stable security definer set search_path=public,pg_temp as $$
  select full_revision::text from public.class_data_version where singleton and public.has_class_record_access() and public.has_class_record_admin_access()
$$;
revoke all on function public.get_class_full_version() from public;
grant execute on function public.get_class_full_version() to anon,authenticated,service_role;
notify pgrst,'reload schema';
