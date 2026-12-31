create or replace function class_archive_internal.exam_assignment(v uuid, rules jsonb, salt uuid)
returns text[] language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare
  routes jsonb; preferred int;
  types text[]; choices jsonb:='{}'; matches text[]; parents int[]; queue int[];
  n int; root int; current_slot int; occupied int; cursor_pos int; k text; g text; tmp text;
begin
  select array_agg(r->>'type' order by pos,t) into types
    from jsonb_array_elements(rules) with ordinality rs(r,pos),generate_series(1,(r->>'count')::int) t;
  n:=cardinality(types);
  matches:=array_fill(null::text,array[n]);
  for k in select distinct unnest(types) loop
    choices:=choices||jsonb_build_object(k,(select jsonb_agg(grp order by rank,grp) from (
      select grp,md5(salt::text||':group:'||k||':'||grp) rank from (
        select distinct grp from class_archive_internal.exam_pool where version=v and kind=k
      ) groups order by rank,grp limit n
    ) ordered));
  end loop;
  -- Preserve the first draw. Only promote a different certified distance
  -- within the first four seeded groups, never delete a matching edge.
  routes:=choices->'links';
  if jsonb_typeof(routes)='array' then
    with shortlist as (
      select pos, (select (p.item->>'distance')::int from class_archive_internal.exam_pool p
        where p.version=v and p.kind='links' and p.grp=c.grp
        order by p.batch,p.seq limit 1) as distance
      from jsonb_array_elements_text(routes) with ordinality c(grp,pos) where pos<=4
    )
    select min(pos)::int-1 into preferred from shortlist
      where distance<>(select distance from shortlist where pos=1);
    if preferred>1 then
      choices:=jsonb_set(choices,'{links}',jsonb_insert(routes-preferred,'{1}',routes->preferred));
    end if;
  end if;
  for root in 1..n loop
    queue:=array[root]; cursor_pos:=1; parents:=array_fill(0,array[n]);
    <<search>>
    while cursor_pos<=cardinality(queue) loop
      current_slot:=queue[cursor_pos]; cursor_pos:=cursor_pos+1;
      if choices->types[current_slot]='null' then exit; end if;
      for g in select value from jsonb_array_elements_text(choices->types[current_slot]) loop
        occupied:=array_position(matches,g);
        if occupied is null then
          while current_slot<>0 loop
            tmp:=matches[current_slot]; matches[current_slot]:=g;
            g:=tmp; current_slot:=parents[current_slot];
          end loop;
          exit search;
        elsif not occupied=any(queue) then
          queue:=array_append(queue,occupied); parents[occupied]:=current_slot;
        end if;
      end loop;
    end loop;
    if matches[root] is null then raise exception 'No complete exam allocation' using errcode='22023'; end if;
  end loop;
  return matches;
end $$;

-- Diagnostic only, never used to score or to construct an open paper.
create function class_archive_internal.exam_invalid_step(item jsonb, a jsonb)
returns int language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  q jsonb:=item->'question'; src text:=q->>'start'; dest text; slot text; k int;
  seen text[]:=array[src]; used text[]:='{}'; doc text; edge jsonb;
begin
  if jsonb_typeof(a) is distinct from 'array' then return null; end if;
  if jsonb_array_length(a)%2=0 then return null; end if;
  k:=(jsonb_array_length(a)+1)/2;
  for i in 0..k-1 loop
    slot:=a->>(2*i);
    dest:=case when i=k-1 then q->>'end' else a->>(2*i+1) end;
    if jsonb_typeof(a->(2*i)) is distinct from 'string' or slot!~'^(0|[1-9][0-9]{0,8})$'
       or (i<k-1 and (jsonb_typeof(a->(2*i+1)) is distinct from 'string' or dest=q->>'end'))
       or dest='' or dest=any(seen) then return i+1; end if;
    doc:=item->'sources'->>(slot::int);
    edge:=item->'members'->(slot::int);
    if doc is null or doc=any(used) or edge is null or not (edge ? src and edge ? dest)
      then return i+1; end if;
    seen:=array_append(seen,dest); used:=array_append(used,doc); src:=dest;
  end loop;
  return null;
end $$;
revoke all on function class_archive_internal.exam_invalid_step(jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function public.class_exam(action text,paper_id uuid default null,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  disposition text;
  sid uuid; pid uuid:=paper_id; today date; p class_archive_internal.exam_papers;
  attempt class_archive_internal.exam_attempts; label text; grades jsonb;
  released boolean; result jsonb; practice_mode boolean:=action='practice';
begin
  if public.has_class_record_access() is not true then raise insufficient_privilege; end if;
  if action is null or action not in ('today','challenge','read','submit','practice','history','library','catalog','reveal','forget','clock')
    or jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text)>(case when action in ('submit','practice') then 131072 else 16384 end)
    then raise exception 'Invalid request' using errcode='22023'; end if;
  select id into sid from public.invite_access_sessions
    where token_hash=public.hash_invite_secret(current_setting('request.headers')::jsonb->>'x-class-record-access')
    and revoked_at is null and expires_at>clock_timestamp() for update;
  if sid is null then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock_shared(49131,701);
  today:=class_archive_internal.exam_day(class_archive_internal.exam_now());
  if action='clock' then
    return jsonb_build_object('live',today>=date '2027-01-01','launch',today=date '2026-12-31','midnight',
      ceil(extract(epoch from (((today+1)::timestamp at time zone 'Asia/Shanghai')-class_archive_internal.exam_now()))*1000));
  end if;
  if action='library' or action='catalog' then
    -- Draft UUIDs confer no access beyond read. Limit the local batch, never the session history.
    if jsonb_typeof(coalesce(payload->'ids','[]')) <> 'array'
      or payload-'ids'<>'{}' then raise exception 'Invalid index' using errcode='22023'; end if;
    result:=jsonb_build_object('today',today,'releaseAt',(today+1)::timestamp at time zone 'Asia/Shanghai','papers',coalesce((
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
        where class_archive_internal.exam_active(e.exam_day,e.created_at,today) and l.kind is distinct from 'deleted' and (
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
    result:=jsonb_build_object('days',coalesce((select jsonb_agg(jsonb_build_object(
        'id',e.id,'date',e.exam_day,'submitted',a.paper_id is not null) order by e.exam_day desc)
      from class_archive_internal.exam_papers e left join class_archive_internal.exam_attempts a
      on a.paper_id=e.id and a.session_id=sid
      where e.exam_day<today and class_archive_internal.exam_active(e.exam_day,e.created_at,today)),'[]'));
  end if;
  if result is not null then
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
    return result;
  end if;
  if action='today' then pid:=class_archive_internal.make_exam();
  elsif action='challenge' then
    if payload->>'request' is null then raise exception 'Missing request' using errcode='22023'; end if;
    pid:=class_archive_internal.make_exam(sid,(payload->>'request')::uuid);
  end if;
  select * into p from class_archive_internal.exam_papers where id=pid;
  if not found then raise exception 'Unknown paper' using errcode='P0002'; end if;
  if not class_archive_internal.exam_active(p.exam_day,p.created_at,today) then
    raise exception 'Retired paper' using errcode='PT410'; end if;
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
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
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
      when 5 then grades:=class_archive_internal.exam_marks_v5(p.items,payload->'answers');
      when 4 then grades:=class_archive_internal.exam_marks_v4(p.items,payload->'answers');
      when 3 then grades:=class_archive_internal.exam_marks_v3(p.items,payload->'answers');
      else raise exception 'Unsupported rubric';
    end case;
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today
      then raise exception 'Window changed' using errcode='PT409'; end if;
    insert into class_archive_internal.exam_attempts(paper_id,session_id,nickname,practice,answers,marks,score)
      values(pid,sid,label,practice_mode,payload->'answers',grades,
        (select sum(value::int) from jsonb_array_elements_text(grades))) returning * into attempt;
  end if;
  result:=jsonb_build_object('id',pid,'date',p.exam_day,'submitted',attempt.paper_id is not null,
    'releaseAt',((p.exam_day+1)::timestamp at time zone 'Asia/Shanghai'),
    'closed',p.exam_day is not null and released);
  -- Return before constructing any score-bearing projection, including on retries.
  if attempt.paper_id is not null and not released then
    if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
    return result;
  end if;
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
      'invalidSteps',(select jsonb_object_agg(n::text,
        class_archive_internal.exam_invalid_step(i,attempt.answers->(n::int-1)))
        from jsonb_array_elements(p.items) with ordinality x(i,n)
        where p.grader=5 and i#>>'{question,type}'='links' and attempt.marks->>(n::int-1)='0'),
      'hostScore',(select a.score from class_archive_internal.exam_attempts a
        where a.paper_id=pid and a.session_id=p.creator and p.creator<>sid)));
  end if;
  if p.exam_day is not null and released then
    result:=result||jsonb_build_object('board',coalesce((select jsonb_agg(to_jsonb(t) order by t.rank,t.nickname)
      from (select rank() over(order by a.score desc) as rank,a.nickname,a.score,a.session_id=sid as mine
        from class_archive_internal.exam_attempts a where a.paper_id=pid and a.nickname is not null and not a.practice) t),'[]'));
  end if;
  if class_archive_internal.exam_day(class_archive_internal.exam_now())<>today then raise exception 'Window changed' using errcode='PT409'; end if;
  return result;
end $$;
