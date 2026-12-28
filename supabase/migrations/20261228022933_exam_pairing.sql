-- Keep v1, including unanswered historical challenges. Only new snapshots use v2.
alter table class_archive_internal.exam_papers alter column grader set default 2;

create function class_archive_internal.exam_marks_v2(items jsonb,answers jsonb)
returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  item jsonb; a jsonb; marks jsonb:='[]'; matches integer;
begin
  if jsonb_typeof(answers) is distinct from 'array' or jsonb_array_length(answers)<>jsonb_array_length(items)
    then raise exception 'Invalid answer count' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(items) loop
    a:=answers->jsonb_array_length(marks);
    if item#>>'{question,type}'<>'pair' or a='null' then
      marks:=marks||class_archive_internal.exam_marks_v1(jsonb_build_array(item),jsonb_build_array(a));
      continue;
    end if;
    if jsonb_typeof(a)<>'array' or jsonb_array_length(a)<>3
      or exists(select from jsonb_array_elements(a) part where jsonb_typeof(part)<>'string')
      or exists(select from jsonb_array_elements_text(a) x(id) where id<>''
        and not exists(select from jsonb_array_elements(item#>'{question,people}') p where p->>'id'=x.id))
      or exists(select from jsonb_array_elements_text(a) x(id) where id<>'' group by id having count(*)>1)
      then raise exception 'Invalid pairing' using errcode='22023'; end if;
    select count(*) into matches from generate_series(0,2) i
      where a->>i<>'' and a->>i=item->'answer'->>i;
    marks:=marks||to_jsonb((array[0,3,6,10])[1+matches]);
  end loop;
  return marks;
end $$;

revoke all on function class_archive_internal.exam_marks_v2 from public,anon,authenticated,service_role;

create or replace function public.class_exam(action text,paper_id uuid default null,payload jsonb default '{}')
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
    case p.grader
      when 1 then grades:=class_archive_internal.exam_marks_v1(p.items,payload->'answers');
      when 2 then grades:=class_archive_internal.exam_marks_v2(p.items,payload->'answers');
      else raise exception 'Unsupported rubric';
    end case;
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

notify pgrst,'reload schema';
