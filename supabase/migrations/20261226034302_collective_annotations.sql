-- Independent of archive publication and revisions. Orphans remain available for review.
create table class_archive_internal.annotations (
  id uuid primary key default gen_random_uuid(),
  archive_id uuid not null,
  entity text not null check (entity in ('record','message','supplement')),
  session_id uuid not null,
  request_id uuid not null,
  submitted_at timestamptz not null default clock_timestamp(),
  original jsonb not null,
  body text not null check (length(body) between 1 and 2000 and body ~ '[^[:space:]　]'),
  signature text not null check (signature in ('anonymous','nickname','person')),
  person_id uuid,
  byline text not null,
  status text not null default 'pending' check (status in ('pending','published','rejected','withdrawn')),
  reviewed_at timestamptz,
  published_at timestamptz,
  history jsonb not null default '[]',
  unique(session_id,request_id),
  check ((signature='person') = (person_id is not null)),
  check ((status in ('published','withdrawn')) = (published_at is not null)),
  check ((status='pending') = (reviewed_at is null))
);
alter table class_archive_internal.annotations enable row level security;
revoke all on class_archive_internal.annotations from public,anon,authenticated,service_role;
create index annotations_rate on class_archive_internal.annotations(session_id,submitted_at);
create index annotations_read on class_archive_internal.annotations(archive_id,published_at,id)
  where status='published';

-- Count before filtering hidden rows. A collision must never rebind an existing note.
create view class_archive_internal.annotation_targets as
  select archive_id,entity,hidden,heading,content,author,count(*) over(partition by archive_id) as matches
  from (
    select archive_id,'record' as entity,hidden,concat_ws(' · ',record_date,title) as heading,content,author
      from public.class_records
    union all select archive_id,'message',hidden,page,content,author from public.class_page_messages
    union all select archive_id,'supplement',hidden,page,content,author from public.class_page_supplements
  ) targets where archive_id is not null;
revoke all on class_archive_internal.annotation_targets from public,anon,authenticated,service_role;

do $$
begin
  if exists(select 1 from class_archive_internal.annotation_targets where matches<>1) then
    raise exception 'Ambiguous archive UUID';
  end if;
end $$;

create function class_archive_internal.annotation_byline(kind text, person uuid, nickname text)
returns text language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare label text;
begin
  if kind='anonymous' and person is null and nickname is null then return '佚名'; end if;
  if kind='person' and nickname is null then
    select name into label from public.class_people where archive_id=person;
    if length(btrim(label))>0 then return label; end if;
  end if;
  if kind='nickname' and person is null and length(nickname) between 1 and 24
      and nickname ~ '[^[:space:]　]' and nickname !~ U&'[[:cntrl:]<>\200B-\200F\202A-\202E\2066-\2069]' then
    return btrim(nickname);
  end if;
  raise exception 'Invalid signature' using errcode='22023';
end $$;
revoke all on function class_archive_internal.annotation_byline from public,anon,authenticated,service_role;

-- A null target returns a single counts map, including zeros for accessible targets.
create function public.get_class_annotations(wanted uuid, include_hidden boolean)
returns jsonb language plpgsql stable security definer set search_path=pg_catalog,pg_temp as $$
declare result jsonb;
begin
  if public.has_class_record_access() is not true or (include_hidden and public.has_class_record_admin_access() is not true) then
    raise insufficient_privilege;
  end if;
  if wanted is null then
    select coalesce(jsonb_object_agg(t.archive_id,coalesce(a.total,0)),'{}') into result
    from class_archive_internal.annotation_targets t left join (
      select archive_id,entity,count(*) as total from class_archive_internal.annotations
      where status='published' group by archive_id,entity
    ) a using(archive_id,entity)
    where t.matches=1 and (not t.hidden or include_hidden);
  else
    select (select coalesce(jsonb_agg(jsonb_build_object('id',id,'body',body,'byline',byline,
      'published_at',published_at) order by published_at,id),'[]')
      from class_archive_internal.annotations a
      where a.archive_id=t.archive_id and a.entity=t.entity and a.status='published')
    into result from class_archive_internal.annotation_targets t
    where t.archive_id=wanted and t.matches=1 and (not t.hidden or include_hidden);
  end if;
  return result;
end $$;

create function public.submit_class_annotation(wanted uuid,include_hidden boolean,request_id uuid,
  body text,signature text,person_id uuid,nickname text)
returns uuid language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  sid uuid; target text; label text; payload jsonb; saved record; receipt uuid;
begin
  if public.has_class_record_access() is not true or (include_hidden and public.has_class_record_admin_access() is not true) then
    raise insufficient_privilege;
  end if;
  -- Serialize retries and the rolling quota even across tabs.
  select id into strict sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
      and revoked_at is null and expires_at>now() for update;
  select entity into target from class_archive_internal.annotation_targets
    where archive_id=wanted and matches=1 and (not hidden or include_hidden);
  if target is null then raise insufficient_privilege; end if;
  if request_id is null or body is null or length(body) not between 1 and 2000
     or body !~ '[^[:space:]　]' then raise exception 'Invalid submission' using errcode='22023'; end if;
  payload := jsonb_build_object('body',body,'signature',signature,'person_id',person_id,'nickname',nickname);
  select a.* into saved from class_archive_internal.annotations a
    where a.session_id=sid and a.request_id=submit_class_annotation.request_id;
  if found then
    if saved.archive_id<>wanted or saved.entity<>target or saved.original-'byline'<>payload then
      raise exception 'Changed submission' using errcode='22023';
    end if;
    return saved.id;
  end if;
  label := class_archive_internal.annotation_byline(signature,person_id,nickname);
  if (select count(*) from class_archive_internal.annotations
      where session_id=sid and submitted_at>now()-interval '10 minutes') >= 5 then
    raise exception 'Submission limit' using errcode='PT429';
  end if;
  insert into class_archive_internal.annotations(archive_id,entity,session_id,request_id,original,body,signature,person_id,byline)
    values(wanted,target,sid,request_id,payload||jsonb_build_object('byline',label),body,signature,person_id,label)
    returning id into receipt;
  return receipt;
end $$;

-- Only the local service-role CLI may access these functions. Never expose a table row as a reader result.
create function public.manage_class_annotations(action text, options jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  wanted uuid := (options->>'id')::uuid;
  note class_archive_internal.annotations%rowtype;
  result jsonb; stamp timestamptz; restored integer;
begin
  if action='export' then
    return (select coalesce(jsonb_agg(a order by a.id),'[]') from class_archive_internal.annotations a);
  elsif action='restore' then
    lock table class_archive_internal.annotations in share row exclusive mode;
    insert into class_archive_internal.annotations
      select * from jsonb_populate_recordset(null::class_archive_internal.annotations,options->'rows')
      on conflict(id) do nothing;
    get diagnostics restored = row_count;
    if exists(select 1 from jsonb_array_elements(options->'rows') item
      left join class_archive_internal.annotations a on a.id=(item->>'id')::uuid
      where to_jsonb(a) is distinct from item) then raise exception 'Conflicting backup'; end if;
    return jsonb_build_object('restored',restored);
  elsif action in ('list','show') then
    select coalesce(jsonb_agg(
      (to_jsonb(a)-'session_id'-'request_id') || jsonb_build_object('record',
        jsonb_build_object('heading',t.heading,'author',t.author,'hidden',t.hidden,
          'content',case when action='show' then t.content else left(t.content,80) end))
      order by a.submitted_at,a.id),'[]') into result
    from class_archive_internal.annotations a left join class_archive_internal.annotation_targets t
      on t.archive_id=a.archive_id and t.entity=a.entity and t.matches=1
    where case when action='list' then a.status=options->>'status' else a.id=wanted end;
    return result;
  end if;
  select * into strict note from class_archive_internal.annotations where id=wanted for update;
  if action='approve' and note.status='pending' then
    if not exists(select 1 from class_archive_internal.annotation_targets t
        where t.archive_id=note.archive_id and t.entity=note.entity and matches=1) then
      raise exception 'Missing or ambiguous record';
    end if;
    if options ? 'signature' then
      note.signature := options->>'signature';
      note.person_id := (options->>'person_id')::uuid;
      note.byline := class_archive_internal.annotation_byline(note.signature,note.person_id,options->>'nickname');
    end if;
    if options ? 'body' then note.body := options->>'body'; end if;
    note.status := 'published';
  elsif action='reject' and note.status='pending' then note.status := 'rejected';
  elsif action='withdraw' and note.status='published' then note.status := 'withdrawn';
  else raise exception 'Invalid review transition';
  end if;
  if action='approve' then
    -- Preserve approval order even when two reviews share a clock tick.
    perform pg_advisory_xact_lock(49132,hashtext(note.archive_id::text));
    select greatest(clock_timestamp(),max(published_at)+interval '1 microsecond') into stamp
      from class_archive_internal.annotations where archive_id=note.archive_id;
  else
    stamp := clock_timestamp();
  end if;
  update class_archive_internal.annotations set status=note.status, reviewed_at=stamp,
    published_at=case when action='approve' then stamp else note.published_at end,
    body=note.body,signature=note.signature,person_id=note.person_id,byline=note.byline,
    history=history||jsonb_build_array(jsonb_build_object('action',action,'at',stamp,
      'body',note.body,'signature',note.signature,'person_id',note.person_id,'byline',note.byline))
    where id=wanted;
  return jsonb_build_object('id',wanted,'status',note.status);
end $$;

revoke all on function public.get_class_annotations,public.submit_class_annotation,
  public.manage_class_annotations from public,anon,authenticated,service_role;
grant execute on function public.get_class_annotations,public.submit_class_annotation to anon,authenticated;
grant execute on function public.manage_class_annotations to service_role;
notify pgrst,'reload schema';
