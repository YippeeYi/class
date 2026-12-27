-- Only a trusted compiler can supply a bank. The current bank is replaceable,
-- while each issued paper owns its immutable question, rubric and evidence snapshot.
create table class_archive_internal.exam_bank (
  singleton boolean primary key default true check (singleton),
  version uuid not null,
  rules jsonb not null,
  items jsonb not null
);
create table class_archive_internal.exam_papers (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  exam_day date unique,
  creator uuid,
  request_id uuid,
  seed uuid not null default gen_random_uuid(),
  bank_version uuid not null,
  grader integer not null default 1,
  items jsonb not null,
  unique (creator, request_id),
  check ((exam_day is null) = (creator is not null) and (creator is null) = (request_id is null))
);
create table class_archive_internal.exam_attempts (
  paper_id uuid references class_archive_internal.exam_papers,
  session_id uuid not null,
  submitted_at timestamptz not null default clock_timestamp(),
  nickname text,
  practice boolean not null,
  answers jsonb not null,
  marks jsonb not null,
  score integer not null check(score between 0 and 100),
  primary key(paper_id,session_id)
);
create index exam_attempt_rate on class_archive_internal.exam_attempts(session_id,submitted_at);
create index exam_creation_rate on class_archive_internal.exam_papers(creator,created_at) where creator is not null;
alter table class_archive_internal.exam_bank enable row level security;
alter table class_archive_internal.exam_papers enable row level security;
alter table class_archive_internal.exam_attempts enable row level security;
revoke all on class_archive_internal.exam_bank,class_archive_internal.exam_papers,
  class_archive_internal.exam_attempts from public,anon,authenticated,service_role;

create function class_archive_internal.exam_day(instant timestamptz)
returns date language sql immutable set search_path=pg_catalog,pg_temp as $$
  select (instant at time zone 'Asia/Shanghai')::date
$$;

create function class_archive_internal.exam_visible(items jsonb)
returns boolean language sql stable set search_path=pg_catalog,pg_temp as $$
  select not exists (
    select from jsonb_array_elements(items) i, jsonb_array_elements_text(i->'sources') s
    where not exists (select from public.class_records r
      where r.archive_id=s::uuid and not r.hidden and r.chapter='main'))
$$;

create function public.manage_exam_bank(bank jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if bank is null then
    return jsonb_build_object('records',(select jsonb_agg(jsonb_build_object(
        'id',archive_id,'archiveId',archive_id,'content',content,'recordKind',record_kind,
        'chapter',chapter,'author',coalesce(author,''),'date',coalesce(record_date,''),'hidden',hidden)
        order by archive_id) from public.class_records where not hidden and chapter='main' and archive_id is not null),
      'people',(select jsonb_agg(jsonb_build_object('id',id,'archiveId',archive_id,'name',name,
        'alias',alias,'aliases',aliases,'role',coalesce(role,'student')) order by id) from public.class_people));
  end if;
  if (select sum((r->>'points')::int*(r->>'count')::int) from jsonb_array_elements(bank->'rules') r) is distinct from 100
    or exists(select from jsonb_array_elements(bank->'rules') r where (r->>'points')::int<=0 or (r->>'count')::int<=0)
    or not class_archive_internal.exam_visible(bank->'items')
    or exists(select from jsonb_array_elements(bank->'items') i where
      not (i ?& array['question','answer','group','sources']) or jsonb_array_length(i->'sources')<1
      or (i->'question')-array['type','prompt','body','options','people','records','start','end','steps','clues'] <> '{}')
  then raise exception 'Invalid exam bank' using errcode='22023'; end if;
  insert into class_archive_internal.exam_bank(version,rules,items)
    values ((bank->>'version')::uuid,bank->'rules',bank->'items')
    on conflict(singleton) do update set version=excluded.version,rules=excluded.rules,items=excluded.items;
  return bank->'version';
end $$;

-- A daily run and a first reader racing one another must see exactly one snapshot.
create function class_archive_internal.make_exam(owner_id uuid default null,nonce uuid default null)
returns uuid language plpgsql set search_path=pg_catalog,pg_temp as $$
declare
  d date; pid uuid; salt uuid:=gen_random_uuid(); b class_archive_internal.exam_bank;
  section jsonb; chosen jsonb; picked jsonb:='[]'; used text[]:='{}'; total integer;
begin
  if owner_id is null then
    d:=class_archive_internal.exam_day(clock_timestamp());
    select id into pid from class_archive_internal.exam_papers where exam_day=d;
    if found then return pid; end if;
    perform pg_advisory_xact_lock(428601,d-date '2020-01-01');
    select id into pid from class_archive_internal.exam_papers where exam_day=d;
    if found then return pid; end if;
  else
    select id into pid from class_archive_internal.exam_papers where creator=owner_id and request_id=nonce;
    if found then return pid; end if;
    if (select count(*) from class_archive_internal.exam_papers
        where creator=owner_id and created_at>clock_timestamp()-interval '1 hour')>=6
      then raise exception 'Challenge limit' using errcode='PT429'; end if;
  end if;
  select * into strict b from class_archive_internal.exam_bank;
  for section in select value from jsonb_array_elements(b.rules) loop
    total:=(section->>'count')::int;
    for chosen in
      select item from (
        select distinct on (i->>'group') i item,md5(salt::text||ordinality::text) draw
        from jsonb_array_elements(b.items) with ordinality candidates(i,ordinality)
        where i#>>'{question,type}'=section->>'type' and not (i->>'group'=any(used))
          and class_archive_internal.exam_visible(jsonb_build_array(i))
        order by i->>'group',draw
      ) pool order by draw limit total
    loop
      picked:=picked||jsonb_build_array(jsonb_set(chosen,'{question,points}',section->'points'));
      used:=array_append(used,chosen->>'group');
      total:=total-1;
    end loop;
    if total<>0 then raise exception 'Insufficient distinct exam sources' using errcode='P0002'; end if;
  end loop;
  insert into class_archive_internal.exam_papers(exam_day,creator,request_id,seed,bank_version,items)
    values(d,owner_id,nonce,salt,b.version,picked) returning id into pid;
  return pid;
end $$;

-- Version 1 uses whole-question marks. Evidence is checked against the selected
-- record's participants, never against just the reference path.
create function class_archive_internal.exam_marks_v1(items jsonb,answers jsonb)
returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  item jsonb; q jsonb; a jsonb; marks jsonb:='[]'; valid boolean; k integer; v text;
  steps integer; src text; dest text; seen text[]; members jsonb;
begin
  if jsonb_typeof(answers) is distinct from 'array' or jsonb_array_length(answers)<>jsonb_array_length(items)
    then raise exception 'Invalid answer count' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(items) loop
    q:=item->'question'; a:=answers->jsonb_array_length(marks);
    valid:=false;
    if a='null' then null;
    elsif q->>'type'='links' then
      steps:=(q->>'steps')::int;
      if jsonb_typeof(a)<>'array' or jsonb_array_length(a)<>2*steps-1
         or exists(select from jsonb_array_elements(a) part where jsonb_typeof(part)<>'string')
        then raise exception 'Invalid path' using errcode='22023'; end if;
      src:=q->>'start'; seen:=array[src]; valid:=true;
      for k in 0..steps-1 loop
        v:=a->>(2*k);
        dest:=case when k=steps-1 then q->>'end' else a->>(2*k+1) end;
        if v!~'^(0|[1-9][0-9]?)$' or (item->'members'->(v::int)) is null or
          not exists(select from jsonb_array_elements(q->'people') p where p->>'id'=dest)
          then raise exception 'Invalid option' using errcode='22023'; end if;
        members:=item->'members'->(v::int);
        valid:=valid and not (dest=any(seen)) and members ? src and members ? dest;
        seen:=array_append(seen,dest); src:=dest;
      end loop;
    else
      if jsonb_typeof(a)<>'string' then raise exception 'Invalid answer' using errcode='22023'; end if;
      v:=a#>>'{}';
      if length(v) not between 1 and 64 or v~'[[:cntrl:]]'
        or (q->>'type' in ('choice','judge') and (v!~'^[0-9]$' or q->'options'->(v::int) is null))
        or (q->>'type'='guess' and not exists(select from jsonb_array_elements(q->'people') p where p->>'id'=v))
        then raise exception 'Invalid option' using errcode='22023'; end if;
      valid:=case when q->>'type'='fill' then lower(btrim(v))=lower(btrim(item->>'answer'))
                  else a=item->'answer' end;
    end if;
    marks:=marks||to_jsonb(case when valid then (q->>'points')::int else 0 end);
  end loop;
  return marks;
end $$;

create function public.class_exam(action text,paper_id uuid default null,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  sid uuid; pid uuid:=paper_id; today date; p class_archive_internal.exam_papers;
  attempt class_archive_internal.exam_attempts; label text; grades jsonb;
  released boolean; result jsonb; practice_mode boolean:=action='practice';
begin
  if public.has_class_record_access() is not true then raise insufficient_privilege; end if;
  if action is null or action not in ('today','challenge','read','submit','practice','history')
    or jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>16384
    then raise exception 'Invalid request' using errcode='22023'; end if;
  select id into sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
    and revoked_at is null and expires_at>clock_timestamp() for update;
  if sid is null then raise insufficient_privilege; end if;
  today:=class_archive_internal.exam_day(clock_timestamp());
  if action='history' then
    return jsonb_build_object('days',coalesce((select jsonb_agg(jsonb_build_object(
        'id',e.id,'date',e.exam_day,'submitted',a.paper_id is not null) order by e.exam_day desc)
      from class_archive_internal.exam_papers e left join class_archive_internal.exam_attempts a
      on a.paper_id=e.id and a.session_id=sid
      where e.exam_day<today),'[]'));
  elsif action='today' then pid:=class_archive_internal.make_exam();
  elsif action='challenge' then
    if payload->>'request' is null then raise exception 'Missing request' using errcode='22023'; end if;
    pid:=class_archive_internal.make_exam(sid,(payload->>'request')::uuid);
  end if;
  select * into p from class_archive_internal.exam_papers where id=pid;
  if not found then raise exception 'Unknown paper' using errcode='P0002'; end if;
  if not class_archive_internal.exam_visible(p.items) then
    raise exception 'Paper withdrawn' using errcode='P0002';
  end if;
  select * into attempt from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
  released:=p.exam_day is null or p.exam_day<today;
  if action in ('submit','practice') and attempt.paper_id is null then
    if practice_mode is distinct from (p.exam_day is not null and released)
      then raise exception 'Window changed' using errcode='PT409'; end if;
    if (select count(*) from class_archive_internal.exam_attempts where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')>=12
      then raise exception 'Submission limit' using errcode='PT429'; end if;
    label:=payload->>'nickname';
    if (payload-array['answers','nickname'])<>'{}' or (label is not null and (
        jsonb_typeof(payload->'nickname')<>'string' or p.exam_day is null or practice_mode or
        length(label) not between 1 and 16 or label!~'^[a-zA-Z0-9一-鿿·_-]+$' or
        label!~'[a-zA-Z0-9一-鿿]'))
      then raise exception 'Invalid nickname' using errcode='22023'; end if;
    if p.grader<>1 then raise exception 'Unsupported rubric'; end if;
    grades:=class_archive_internal.exam_marks_v1(p.items,payload->'answers');
    if p.exam_day is not null and not practice_mode and class_archive_internal.exam_day(clock_timestamp())<>p.exam_day
      then raise exception 'Window changed' using errcode='PT409'; end if;
    insert into class_archive_internal.exam_attempts(paper_id,session_id,nickname,practice,answers,marks,score)
      values(pid,sid,label,practice_mode,payload->'answers',grades,
        (select sum(value::int) from jsonb_array_elements_text(grades))) returning * into attempt;
  end if;
  result:=jsonb_build_object('id',pid,'date',p.exam_day,'submitted',attempt.paper_id is not null,
    'releaseAt',((p.exam_day+1)::timestamp at time zone 'Asia/Shanghai'),
    'closed',p.exam_day is not null and released);
  -- Return before constructing any score-bearing projection, including on retries.
  if attempt.paper_id is not null and not released then return result; end if;
  result:=result||jsonb_build_object('questions',(select jsonb_agg((i->'question')||jsonb_build_object('number',n) order by n)
    from jsonb_array_elements(p.items) with ordinality x(i,n)));
  if attempt.paper_id is not null and released then
    result:=result||jsonb_build_object('result',jsonb_build_object('score',attempt.score,
      'marks',attempt.marks,'answers',attempt.answers,'nickname',attempt.nickname,'practice',attempt.practice,
      'key',(select jsonb_agg(jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
        from jsonb_array_elements(p.items) with ordinality x(i,n)),
      'hostScore',(select a.score from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=p.creator and p.creator<>sid)));
  end if;
  if p.exam_day is not null and released then
    result:=result||jsonb_build_object('board',coalesce((select jsonb_agg(to_jsonb(t) order by t.rank,t.nickname)
      from (select rank() over(order by a.score desc) as rank,a.nickname,a.score,a.session_id=sid as mine
        from class_archive_internal.exam_attempts a where a.paper_id=pid and a.nickname is not null and not a.practice) t),'[]'));
  end if;
  return result;
end $$;

revoke all on function class_archive_internal.exam_day, class_archive_internal.exam_visible, class_archive_internal.make_exam,
  class_archive_internal.exam_marks_v1, public.class_exam, public.manage_exam_bank
  from public,anon,authenticated,service_role;
grant execute on function public.class_exam to anon,authenticated;
grant execute on function public.manage_exam_bank to service_role;

-- Supabase Cron runs on UTC. Schedule at 16:00 UTC (00:00 in Shanghai).
-- The same protected function handles first access if a scheduled run was missed.
do $$
begin
  if exists(select from pg_extension where extname='pg_cron') then
    perform cron.schedule('class-archive-exam','0 16 * * *','select class_archive_internal.make_exam()');
  end if;
end $$;
notify pgrst,'reload schema';
