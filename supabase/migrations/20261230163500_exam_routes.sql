-- V5. An edge is a clique of people marked in one document. Any shortest
-- path that reused a document could be shortened by crossing its clique once.
create function class_archive_internal.exam_distances(edges jsonb, origin text)
returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  visited jsonb:=jsonb_build_object(origin,0); frontier text[]:=array[origin]; depth int:=0;
begin
  loop
    select array_agg(distinct id) into frontier
    from jsonb_array_elements(edges) e, jsonb_array_elements_text(e) m(id)
    where e ?| frontier and not visited ? id;
    exit when frontier is null;
    depth:=depth+1;
    visited:=visited||(select jsonb_object_agg(id,depth) from unnest(frontier) t(id));
  end loop;
  return visited;
end $$;

-- Count only complete paths. Witnesses may be longer than the paper limit.
create function class_archive_internal.exam_hops(item jsonb, a jsonb)
returns int language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  q jsonb:=item->'question'; k int; src text:=q->>'start'; dest text; slot text;
  seen text[]:=array[src]; used text[]:='{}'; doc text; edge jsonb;
begin
  if jsonb_typeof(a) is distinct from 'array' then return 0; end if;
  k:=(jsonb_array_length(a)+1)/2;
  if k<2 or k>jsonb_array_length(item->'sources') or jsonb_array_length(a)<>2*k-1
    or exists(select from jsonb_array_elements(a) x where jsonb_typeof(x)<>'string')
    then return 0; end if;
  for i in 0..k-1 loop
    slot:=a->>(2*i);
    dest:=case when i=k-1 then q->>'end' else a->>(2*i+1) end;
    if slot!~'^(0|[1-9][0-9]{0,8})$' or dest='' or dest=any(seen)
       or (i<k-1 and dest=q->>'end') or not (q->'people' @> jsonb_build_array(jsonb_build_object('id',dest)))
       then return 0; end if;
    doc:=item->'sources'->>(slot::int);
    edge:=item->'members'->(slot::int);
    if doc is null or doc=any(used) or edge is null or not (edge ? src and edge ? dest) then return 0; end if;
    seen:=array_append(seen,dest); used:=array_append(used,doc); src:=dest;
  end loop;
  return k;
end $$;

create function class_archive_internal.exam_marks_v5(items jsonb, answers jsonb)
returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  item jsonb; a jsonb; marks jsonb:='[]'; q jsonb; d int; k int; points int;
begin
  if jsonb_typeof(answers) is distinct from 'array' or jsonb_array_length(answers)<>jsonb_array_length(items)
    then raise exception 'Invalid answer count' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(items) loop
    a:=answers->jsonb_array_length(marks);
    q:=item->'question';
    if q->>'type'<>'links' then
      marks:=marks||class_archive_internal.exam_marks_v4(jsonb_build_array(item),jsonb_build_array(a));
      continue;
    end if;
    points:=0;
    k:=class_archive_internal.exam_hops(item,a);
    if k between 2 and (q->>'maxSteps')::int then
      d:=(class_archive_internal.exam_distances(item->'members',q->>'start')->>(q->>'end'))::int;
      if d between 2 and k then points:=greatest(2,10-2*(k-d)); end if;
    end if;
    marks:=marks||to_jsonb(points);
  end loop;
  return marks;
end $$;

create function class_archive_internal.exam_routes_valid(item jsonb)
returns boolean language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare
  q jsonb:=item->'question'; route jsonb; d int;
  first_step boolean:=false; last_step boolean:=false; docs text[]:='{}'; people text[]:=array[q->>'start',q->>'end'];
begin
  d:=(class_archive_internal.exam_distances(item->'members',q->>'start')->>(q->>'end'))::int;
  if d is null or d<2 or d>(q->>'maxSteps')::int or to_jsonb(d) is distinct from item->'distance'
    or class_archive_internal.exam_hops(item,item->'answer')<>d
    or jsonb_typeof(item->'paths') is distinct from 'array' then return false; end if;
  for route in select value from jsonb_array_elements(jsonb_build_array(item->'answer')||(item->'paths')) loop
    if class_archive_internal.exam_hops(item,route)=0 then return false; end if;
    first_step:=first_step or route->>1<>item->'answer'->>1;
    last_step:=last_step or route->>(-2)<>item->'answer'->>(-2);
    for i in 0..jsonb_array_length(route)-1 loop
      if i%2=0 then docs:=array_append(docs,route->>i);
      else people:=array_append(people,route->>i); end if;
    end loop;
  end loop;
  return first_step and last_step and (select count(distinct id) from unnest(docs) t(id))=jsonb_array_length(item->'sources')
    and (select count(distinct id) from unnest(people) t(id))=jsonb_array_length(q->'people');
end $$;

-- The service compiler projects visible person markers once, including records
-- unused in any panel. Check the complete graph against all staged panels.
create function class_archive_internal.exam_network_valid(v uuid, bank jsonb)
returns boolean language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare
  incidence jsonb:=bank->'incidence'; edges jsonb; origin text; distances jsonb;
  diameter int:=0; network jsonb:='{}';
begin
  if jsonb_typeof(incidence) is distinct from 'object' or exists(
    select from jsonb_each(incidence) e(id,ids)
    left join public.class_records r on r.archive_id=e.id::uuid and not r.hidden and r.chapter='main'
    where r.archive_id is null or jsonb_typeof(ids)<>'array'
      or exists(select from jsonb_array_elements_text(ids) m(person)
        where not exists(select from public.class_people p where p.id=m.person
          and (strpos(r.content,'person:'||p.id||'|')>0 or strpos(r.content,'person:'||p.archive_id::text||'|')>0))))
  then return false; end if;
  select jsonb_agg(value) into edges from jsonb_each(incidence) where jsonb_array_length(value)>1;
  for origin in select distinct id from jsonb_array_elements(edges) e,jsonb_array_elements_text(e) t(id) loop
    distances:=class_archive_internal.exam_distances(edges,origin);
    diameter:=greatest(diameter,(select max(value::int) from jsonb_each_text(distances)));
    network:=network||jsonb_build_object(origin,distances);
  end loop;
  return diameter>=2 and to_jsonb(diameter)=bank->'diameter' and not exists(
    select from class_archive_internal.exam_pool pool where version=v and kind='links' and (
      item#>'{question,distinctRecords}' is distinct from 'true'::jsonb
      or item#>'{question,maxSteps}' is distinct from to_jsonb(diameter)
      or item->'distance' is distinct from network->(item#>>'{question,start}')->(item#>>'{question,end}')
      or exists(select from jsonb_array_elements_text(item->'sources') with ordinality s(id,idx)
        where not coalesce(incidence->s.id @> (item->'members'->(idx::int-1)),false)
          or exists(select from jsonb_array_elements_text(incidence->s.id) t(pid)
            where item#>'{question,people}' @> jsonb_build_array(jsonb_build_object('id',pid))
              and not (item->'members'->(idx::int-1) ? pid)))
    ));
end $$;

revoke all on function class_archive_internal.exam_hops(jsonb,jsonb),class_archive_internal.exam_distances(jsonb,text),
  class_archive_internal.exam_routes_valid(jsonb),class_archive_internal.exam_network_valid(uuid,jsonb),
  class_archive_internal.exam_marks_v5(jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function public.manage_exam_bank(bank jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  revision text; item jsonb; q jsonb; stats jsonb; n int; groups int; item_count int;
  v uuid; part int; checksum text; actual int; previous uuid;
begin
  if bank is null then return class_archive_internal.exam_inputs(); end if;
  v:=(bank->>'version')::uuid;
  revision:=bank->>'revision';
  if v is null or revision is null or bank->>'grader' is distinct from '5' or bank->'certification' is distinct from '1'::jsonb
    or jsonb_typeof(bank->'diameter') is distinct from 'number' or bank->>'seed' is null
    or bank->'rules' is distinct from '[{"type":"choice","count":8,"points":5},{"type":"judge","count":2,"points":5},{"type":"fill","count":2,"points":5},{"type":"links","count":2,"points":10},{"type":"pair","count":2,"points":10}]'::jsonb
    then raise exception 'Invalid exam version' using errcode='22023'; end if;
  if not (bank ? 'batch') then perform pg_advisory_xact_lock(49131,701); end if;
  perform pg_advisory_xact_lock(hashtextextended(v::text,415));
  if bank ? 'items' then
    part:=coalesce((bank->>'batch')::int,0);
    checksum:=encode(sha256(convert_to((bank->'items')::text,'UTF8')),'hex');
    if exists(select from class_archive_internal.exam_batches x where x.version=v and x.batch=part) then
      if exists(select from class_archive_internal.exam_batches x where x.version=v and x.batch=part
        and x.digest=checksum and x.revision=bank->>'revision') then return bank->'version'; end if;
      raise exception 'Chunk mismatch' using errcode='22023';
    end if;
    if part<0 or jsonb_typeof(bank->'items')<>'array' or jsonb_array_length(bank->'items')<1
      or exists(select from class_archive_internal.exam_bank where version=v)
      or exists(select from jsonb_array_elements(bank->'items') i where
        not (i ?& array['question','answer','group','sources']) or jsonb_array_length(i->'sources')<1
        or i#>>'{question,type}' not in ('choice','fill','judge','links','pair')
        or (i->'question')-array['type','prompt','body','options','people','records','start','end','minSteps','maxSteps','preview','clues','extended','distinctRecords'] <> '{}'
        or (i#>>'{question,type}' in ('choice','fill','judge') and (i->>'group' is distinct from i#>>'{sources,0}'))
        or (i#>>'{question,type}'='fill' and (octet_length(i->>'answer')>32768 or class_archive_internal.exam_normalize(i->>'answer')=''))
        or (i#>>'{question,type}' in ('choice','judge') and (i#>'{question,options}'->((i->>'answer')::int) is null or
          (select count(distinct class_archive_internal.exam_normalize(label)) from jsonb_array_elements_text(i#>'{question,options}') t(label))
          <>case when i#>>'{question,type}'='choice' then 4 else 2 end))
        or (i ? 'variants' and (i#>>'{question,type}'<>'judge' or i->>'answer'<>'1'
          or jsonb_array_length(i->'variants')<1 or position('⟦替换目标⟧' in i#>>'{question,body}')=0)))
      then raise exception 'Invalid exam batch' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(bank->'items') where value#>>'{question,type}'='links' loop
    q:=item->'question';
    n:=jsonb_array_length(q->'records');
    if item->>'group' is distinct from (q->>'start')||'/'||(q->>'end') or (q->>'start') collate "C">=(q->>'end') collate "C" or not (item ?& array['paths','distance','members']) or not (q ?& array['people','records','start','end'])
       or q->'minSteps' is distinct from '2'::jsonb or q->'maxSteps' is distinct from bank->'diameter' or q->'distinctRecords' is distinct from 'true'::jsonb
       or q-array['people','records','start','end','type','minSteps','maxSteps','distinctRecords']<>'{}'
       or q->>'start'=q->>'end'
       or not (q->'people' @> jsonb_build_array(jsonb_build_object('id',q->>'start'),jsonb_build_object('id',q->>'end')))
       or jsonb_typeof(item->'members') is distinct from 'array'
       or exists(select from jsonb_array_elements(item->'members') g where jsonb_typeof(g)<>'array'
         or jsonb_array_length(g)<2 or exists(select from jsonb_array_elements_text(g) m(id)
           where not (q->'people' @> jsonb_build_array(jsonb_build_object('id',m.id)))))
       or n<2
       or jsonb_array_length(q->'people')<>(select count(distinct p->>'id') from jsonb_array_elements(q->'people') p)
       or exists(select from jsonb_array_elements(q->'records') r where r->>'body' is null)
       or (select count(distinct p->>'id') from jsonb_array_elements(q->'people') p)<4
       or exists(select from jsonb_array_elements(q->'people') p where p-array['id','name']<>'{}')
       or exists(select from jsonb_array_elements(q->'records') r where r-array['number','date','body','preview']<>'{}')
       or (select count(distinct (coalesce(r->>'date',''),regexp_replace(r->>'body','\s','','g'))) from jsonb_array_elements(q->'records') r)<>n
       or (select count(distinct s) from jsonb_array_elements_text(item->'sources') s)<>n
       or jsonb_array_length(item->'sources')<>n or jsonb_array_length(item->'members')<>n
       or class_archive_internal.exam_routes_valid(item) is not true
       then raise exception 'Invalid route evidence' using errcode='22023'; end if;
  end loop;

    insert into class_archive_internal.exam_batches(version,batch,revision,digest,sources)
      select v,part,bank->>'revision',checksum,array_agg(distinct src::uuid)
      from jsonb_array_elements(bank->'items') i, jsonb_array_elements_text(i->'sources') s(src);
    insert into class_archive_internal.exam_pool(version,batch,seq,kind,grp,item)
      select v,part,pos,i#>>'{question,type}',i->>'group',i
      from jsonb_array_elements(bank->'items') with ordinality t(i,pos);
    if bank ? 'batch' then return bank->'version'; end if;
  end if;
  perform pg_advisory_xact_lock(49131,701);
  if revision is distinct from (class_archive_internal.exam_inputs()->>'revision') then
    raise exception 'Exam source changed' using errcode='40001'; end if;
  select version into previous from class_archive_internal.exam_bank;
  if previous=v then return bank->'version'; end if;
  if not (select count(*)=coalesce((bank->>'batches')::int,1) and min(batch)=0 and max(batch)=count(*)-1
      and bool_and(x.revision=bank->>'revision') from class_archive_internal.exam_batches x where version=v)
    or exists(select from (select distinct unnest(sources) id from class_archive_internal.exam_batches where version=v) s
      where not exists(select from public.class_records r where r.archive_id=s.id and not r.hidden and r.chapter='main'))
    then raise exception 'Incomplete or stale exam source' using errcode='22023'; end if;
  select count(*) into actual from class_archive_internal.exam_pool where version=v;
  if actual<>coalesce((bank->>'total')::int,jsonb_array_length(bank->'items')) then
    raise exception 'Incomplete exam bank' using errcode='22023'; end if;
  select count(*),count(distinct grp) into item_count,groups from class_archive_internal.exam_pool where version=v and kind='links';
  if class_archive_internal.exam_network_valid(v,bank) is not true then
    raise exception 'Invalid source graph or distances' using errcode='22023'; end if;
  if groups<2 then raise exception 'Insufficient distinct routes'; end if;
  perform class_archive_internal.exam_assignment(v,bank->'rules',v);
  stats:=jsonb_build_object('revision',revision,'generated',clock_timestamp(),'diameter',bank->'diameter',
    'seed',bank->'seed','certified',item_count,'certification',1,'grader',5,'pending',false,'groups',groups,
    'counts',(select jsonb_object_agg(kind,total) from (select kind,count(*) total from class_archive_internal.exam_pool where version=v group by 1) c),
    'distances',(select jsonb_object_agg(d,total) from (select (jsonb_array_length(pool.item->'answer')+1)/2 d,count(*) total
      from class_archive_internal.exam_pool pool where version=v and kind='links' group by 1) c));
  begin
    insert into class_archive_internal.exam_bank(version,rules,items,publication)
    values (v,bank->'rules','[]',stats)
    on conflict(singleton) do update set version=excluded.version,rules=excluded.rules,items=excluded.items,publication=excluded.publication;
    -- Keep the previous bank and recent interrupted uploads. Frozen papers own their items.
    with expired as (delete from class_archive_internal.exam_batches x where x.version<>v and x.version<>previous
      and x.staged_at<clock_timestamp()-interval '1 day' returning x.version,x.batch)
    delete from class_archive_internal.exam_pool p using expired e where p.version=e.version and p.batch=e.batch;
  exception when others then
    raise exception 'Exam installation failed' using errcode='P7112';
  end;
  return bank->'version';
end $$;

-- A daily run and a first reader racing one another must see exactly one snapshot.
create or replace function class_archive_internal.make_exam(owner_id uuid default null,nonce uuid default null)
returns uuid language plpgsql set search_path=pg_catalog,pg_temp as $$
declare
  d date; pid uuid; salt uuid:=gen_random_uuid(); b class_archive_internal.exam_bank;
  picked jsonb;
begin
  perform pg_advisory_xact_lock_shared(49131,701);
  if owner_id is null then
    d:=class_archive_internal.exam_day(class_archive_internal.exam_now());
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
  if b.publication->>'revision' is distinct from (class_archive_internal.exam_inputs()->>'revision')
    or (b.publication->>'pending')::boolean
    then raise exception 'Exam bank pending' using errcode='P0002'; end if;
  picked:=class_archive_internal.exam_draw(b.version,b.rules,salt);
  if not class_archive_internal.exam_visible(picked) then raise exception 'Paper withdrawn' using errcode='P0002'; end if;
  insert into class_archive_internal.exam_papers(exam_day,creator,request_id,seed,bank_version,items,grader,created_at)
    values(d,owner_id,nonce,salt,b.version,picked,
      coalesce((b.publication->>'grader')::int,4),class_archive_internal.exam_now()) returning id into pid;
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

notify pgrst,'reload schema';
