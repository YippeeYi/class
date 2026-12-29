-- Only private frozen participants connect two people. The public question has no distance.
create function class_archive_internal.exam_marks_v3(items jsonb,answers jsonb)
returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  item jsonb; a jsonb; q jsonb; marks jsonb:='[]'; edge jsonb;
  src text; dest text; slot text; seen text[]; allowed text[]; reachable text[];
  k integer; d integer; points integer;
begin
  if jsonb_typeof(answers) is distinct from 'array' or jsonb_array_length(answers)<>jsonb_array_length(items)
    then raise exception 'Invalid answer count' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(items) loop
    a:=answers->jsonb_array_length(marks);
    q:=item->'question';
    if q->>'type'<>'links' then
      marks:=marks||class_archive_internal.exam_marks_v2(jsonb_build_array(item),jsonb_build_array(a));
      continue;
    end if;
    points:=0;
    if jsonb_typeof(a)='array' then
      k:=(jsonb_array_length(a)+1)/2;
      if k between 1 and 6 and jsonb_array_length(a)=2*k-1 and
         not exists(select from jsonb_array_elements(a) x where jsonb_typeof(x)<>'string') then
        select array_agg(p->>'id') into allowed from jsonb_array_elements(q->'people') p;
        src:=q->>'start'; seen:=array[src];
        for i in 0..k-1 loop
          slot:=a->>(2*i);
          dest:=case when i=k-1 then q->>'end' else a->>(2*i+1) end;
          exit when slot!~'^(0|[1-9][0-9]?)$' or dest='' or dest=any(seen) or not dest=any(allowed);
          edge:=item->'members'->(slot::int);
          exit when edge is null or not (edge ? src and edge ? dest);
          seen:=array_append(seen,dest); src:=dest;
        end loop;
        if cardinality(seen)=k+1 and src=q->>'end' then
          -- Breadth-first layers, independent of both the submitted and sample routes.
          reachable:=array[q->>'start'];
          for depth in 1..k loop
            select array_agg(distinct member) into reachable
              from jsonb_array_elements(item->'members') g,
                   jsonb_array_elements_text(g) m(member)
              where g ?| reachable and member=any(allowed);
            if src=any(reachable) then
              d:=depth;
              points:=greatest(2,10-2*(k-d));
              exit;
            end if;
          end loop;
        end if;
      end if;
    end if;
    marks:=marks||to_jsonb(points);
  end loop;
  return marks;
end $$;
revoke all on function class_archive_internal.exam_marks_v3 from public,anon,authenticated,service_role;

create or replace function public.manage_exam_bank(bank jsonb)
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
  if coalesce(bank->>'grader','2') not in ('2','3')
    or exists(select from jsonb_array_elements(bank->'items') i
      where i#>>'{question,type}'='links' and
        case when bank->>'grader'='3' then
          i#>'{question,maxSteps}' is distinct from '6'::jsonb or (i->'question') ? 'steps'
          or jsonb_typeof(i->'members') is distinct from 'array'
          or jsonb_array_length(i->'members')<>jsonb_array_length(i#>'{question,records}')
          or class_archive_internal.exam_marks_v3(jsonb_build_array(i),jsonb_build_array(i->'answer'))<>'[10]'
        else (i->'question') ? 'maxSteps' or not (i->'question') ? 'steps' end)
    then raise exception 'Incompatible path rubric' using errcode='22023'; end if;
  if (select sum((r->>'points')::int*(r->>'count')::int) from jsonb_array_elements(bank->'rules') r) is distinct from 100
    or exists(select from jsonb_array_elements(bank->'rules') r where (r->>'points')::int<=0 or (r->>'count')::int<=0)
    or not class_archive_internal.exam_visible(bank->'items')
    or exists(select from jsonb_array_elements(bank->'items') i where
      not (i ?& array['question','answer','group','sources']) or jsonb_array_length(i->'sources')<1
      or (i->'question')-array['type','prompt','body','options','people','records','start','end','steps','maxSteps','preview','clues'] <> '{}')
  then raise exception 'Invalid exam bank' using errcode='22023'; end if;
  insert into class_archive_internal.exam_bank(version,rules,items)
    values ((bank->>'version')::uuid,bank->'rules',bank->'items')
    on conflict(singleton) do update set version=excluded.version,rules=excluded.rules,items=excluded.items;
  return bank->'version';
end $$;

-- A daily run and a first reader racing one another must see exactly one snapshot.
create or replace function class_archive_internal.make_exam(owner_id uuid default null,nonce uuid default null)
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
  insert into class_archive_internal.exam_papers(exam_day,creator,request_id,seed,bank_version,items,grader)
    values(d,owner_id,nonce,salt,b.version,picked,
      case when picked @> '[{"question":{"type":"links","maxSteps":6}}]' then 3 else 2 end) returning id into pid;
  return pid;
end $$;

create or replace function public.class_exam(action text,paper_id uuid default null,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  disposition text;
  sid uuid; pid uuid:=paper_id; today date; p class_archive_internal.exam_papers;
  attempt class_archive_internal.exam_attempts; label text; grades jsonb;
  released boolean; result jsonb; practice_mode boolean:=action='practice';
begin
  if public.has_class_record_access() is not true then raise insufficient_privilege; end if;
  if action is null or action not in ('today','challenge','read','submit','practice','history','library','catalog','reveal','forget')
    or jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>16384
    then raise exception 'Invalid request' using errcode='22023'; end if;
  select id into sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
    and revoked_at is null and expires_at>clock_timestamp() for update;
  if sid is null then raise insufficient_privilege; end if;
  today:=class_archive_internal.exam_day(clock_timestamp());
  if action='library' or action='catalog' then
    -- Draft UUIDs confer no access beyond read. Limit the local batch, never the session history.
    if jsonb_typeof(coalesce(payload->'ids','[]')) <> 'array'
      or payload-'ids'<>'{}' then raise exception 'Invalid index' using errcode='22023'; end if;
    return jsonb_build_object('today',today,'releaseAt',(today+1)::timestamp at time zone 'Asia/Shanghai','papers',coalesce((
      with personal as materialized (
        select e.id,e.exam_day,e.created_at,a.submitted_at,a.score,a.practice,
          l.kind is not null as reviewed,
          case when e.exam_day<today and a.nickname is not null and not a.practice then
            1+(select count(*) from class_archive_internal.exam_attempts b where b.paper_id=e.id
              and b.nickname is not null and not b.practice and b.score>a.score)
          end as my_rank,
          class_archive_internal.exam_visible(e.items) as available,
          jsonb_array_length(e.items) as total
        from class_archive_internal.exam_papers e
        left join class_archive_internal.exam_attempts a on a.paper_id=e.id and a.session_id=sid
        left join class_archive_internal.exam_locks l on l.paper_id=e.id and l.session_id=sid
        where l.kind is distinct from 'deleted' and (
          a.paper_id is not null or e.creator=sid or (action='catalog' and e.exam_day<=today)
          or e.id in (select value::uuid from jsonb_array_elements_text(payload->'ids')))
      )
      select jsonb_agg(jsonb_build_object(
        'id',id,'date',exam_day,'submitted',submitted_at is not null,'available',available,'reviewed',reviewed,
        'updatedAt',coalesce(submitted_at,created_at),
        'releaseAt',case when exam_day=today then (exam_day+1)::timestamp at time zone 'Asia/Shanghai' end
      ) || case when available then jsonb_build_object('total',total) else '{}'::jsonb end
        || case when available and submitted_at is not null and (exam_day is null or exam_day<today)
             then jsonb_build_object('score',score,'rank',my_rank,'practice',practice) else '{}'::jsonb end
        order by coalesce(submitted_at,created_at) desc,id)
      from personal
    ),'[]'));
  elsif action='history' then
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
  select kind into disposition from class_archive_internal.exam_locks l
    where l.session_id=sid and l.paper_id=pid;
  if action='forget' then
    -- Legacy clients send {} only for submitted challenges. The session row above
    -- serializes the state check and removal with submissions from other tabs.
    if p.exam_day is not null or payload not in ('{}','{"submitted":true}','{"submitted":false}')
      then raise exception 'Invalid removal' using errcode='22023'; end if;
    if disposition is null then
      select * into attempt from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=sid;
      if found <> coalesce((payload->>'submitted')::boolean,true)
        then raise exception 'Challenge state changed' using errcode='PT409'; end if;
      if attempt.submitted_at is not null then
        delete from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
      end if;
      insert into class_archive_internal.exam_locks(session_id,paper_id,kind,submitted_at)
        values(sid,pid,'deleted',attempt.submitted_at);
    end if;
    return jsonb_build_object('deleted',true);
  end if;
  if disposition='deleted' then raise exception 'Removed' using errcode='PT410'; end if;
  if not class_archive_internal.exam_visible(p.items) then
    raise exception 'Paper withdrawn' using errcode='P0002';
  end if;
  select * into attempt from class_archive_internal.exam_attempts a where a.paper_id=pid and a.session_id=sid;
  released:=p.exam_day is null or p.exam_day<today;
  if action='reveal' then
    if p.exam_day is null or not released or payload<>'{}' or attempt.paper_id is not null
      then raise exception 'Review unavailable' using errcode='22023'; end if;
    insert into class_archive_internal.exam_locks(session_id,paper_id,kind) values(sid,pid,'review')
      on conflict do nothing;
    disposition:='review';
  end if;
  if disposition='review' and action in ('submit','practice') then
    raise exception 'Read only' using errcode='PT423';
  end if;
  if action in ('submit','practice') and attempt.paper_id is null then
    if practice_mode is distinct from (p.exam_day is not null and released)
      then raise exception 'Window changed' using errcode='PT409'; end if;
    if (select count(*) from class_archive_internal.exam_attempts where session_id=sid and
        submitted_at>clock_timestamp()-interval '10 minutes')+
       (select count(*) from class_archive_internal.exam_locks where session_id=sid and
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
      when 3 then grades:=class_archive_internal.exam_marks_v3(p.items,payload->'answers');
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
  if disposition='review' and p.exam_day<today then
    result:=result||jsonb_build_object('review',(select jsonb_agg(
      jsonb_build_object('answer',i->'answer','sources',i->'sources') order by n)
      from jsonb_array_elements(p.items) with ordinality x(i,n)));
  elsif attempt.paper_id is not null and released then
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
