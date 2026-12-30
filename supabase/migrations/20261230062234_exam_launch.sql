-- Existing frozen papers and scores are never rewritten. Only new draws require certification.
alter table class_archive_internal.exam_bank add column publication jsonb;

create function class_archive_internal.exam_now() returns timestamptz
language sql volatile set search_path=pg_catalog,pg_temp as $$select clock_timestamp()$$;

create function class_archive_internal.exam_active(day date, created timestamptz, today date)
returns boolean language sql immutable set search_path=pg_catalog,pg_temp as $$
  select today<date '2027-01-01' or coalesce(day>=date '2027-01-01',created>=timestamptz '2026-12-31 16:00:00+00')
$$;

create function class_archive_internal.exam_inputs() returns jsonb
language sql stable set search_path=pg_catalog,pg_temp as $$
  with snapshot as (
    select jsonb_build_object('records',(select jsonb_agg(jsonb_build_object(
        'id',archive_id,'archiveId',archive_id,'content',content,'recordKind',record_kind,
        'chapter',chapter,'author',coalesce(author,''),'date',coalesce(record_date,''),'hidden',hidden)
        order by archive_id) from public.class_records where not hidden and chapter='main' and archive_id is not null),
      'people',(select jsonb_agg(jsonb_build_object('id',id,'archiveId',archive_id,'name',name,
        'alias',alias,'aliases',aliases,'role',coalesce(role,'student')) order by id) from public.class_people)) as data
  )
  select data||jsonb_build_object('revision',encode(sha256(convert_to(data::text,'UTF8')),'hex')) from snapshot
$$;
revoke all on function class_archive_internal.exam_now(),class_archive_internal.exam_active(date,timestamptz,date),
  class_archive_internal.exam_inputs() from public,anon,authenticated,service_role;

-- Only trusted, prevalidated chunks are addressable. An unpublished version
-- never enters the draw, even if its upload is interrupted.
create table class_archive_internal.exam_pool (
  version uuid not null, batch int not null, seq int not null, kind text not null,
  grp text not null, item jsonb not null, primary key(version,batch,seq)
);
create index exam_pool_draw on class_archive_internal.exam_pool(version,kind,grp);
create table class_archive_internal.exam_batches (
  version uuid not null, batch int not null, revision text not null, digest text not null,
  sources uuid[] not null, staged_at timestamptz not null default clock_timestamp(),
  primary key(version,batch)
);
alter table class_archive_internal.exam_pool enable row level security;
alter table class_archive_internal.exam_batches enable row level security;
revoke all on class_archive_internal.exam_pool,class_archive_internal.exam_batches from public,anon,authenticated,service_role;

create function class_archive_internal.exam_normalize(v text) returns text
language sql immutable set search_path=pg_catalog,pg_temp as $$
  select lower(btrim(regexp_replace(v,U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+',' ','g')))
$$;

create function class_archive_internal.exam_marks_v4(items jsonb, answers jsonb)
returns jsonb language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare i jsonb; a jsonb; marks jsonb:='[]'; v text;
begin
  if jsonb_typeof(answers) is distinct from 'array' or jsonb_array_length(answers)<>jsonb_array_length(items)
    then raise exception 'Invalid answer count' using errcode='22023'; end if;
  for i in select value from jsonb_array_elements(items) loop
    a:=answers->jsonb_array_length(marks);
    if i#>>'{question,type}'='fill' and a<>'null' then
      v:=a#>>'{}';
      if jsonb_typeof(a)<>'string' or octet_length(v)>32768 then raise exception 'Invalid text' using errcode='22023'; end if;
      marks:=marks||jsonb_build_array(case when class_archive_internal.exam_normalize(v)=class_archive_internal.exam_normalize(i->>'answer')
        then (i#>>'{question,points}')::int else 0 end);
    else
      marks:=marks||class_archive_internal.exam_marks_v3(jsonb_build_array(i),jsonb_build_array(a));
    end if;
  end loop;
  return marks;
end $$;

-- Find an augmenting path from each slot. At most N-1 groups can already
-- be occupied, so N distinct neighbours per type preserve every feasible match.
create function class_archive_internal.exam_assignment(v uuid, rules jsonb, salt uuid)
returns text[] language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare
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
revoke all on function class_archive_internal.exam_assignment(uuid,jsonb,uuid),
  class_archive_internal.exam_normalize(text),class_archive_internal.exam_marks_v4(jsonb,jsonb)
  from public,anon,authenticated,service_role;

create or replace function public.manage_exam_bank(bank jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  revision text; item jsonb; q jsonb; stats jsonb; n int; groups int; item_count int;
  v uuid; part int; checksum text; actual int; previous uuid;
begin
  if bank is null then return class_archive_internal.exam_inputs(); end if;
  v:=(bank->>'version')::uuid;
  revision:=bank->>'revision';
  if v is null or revision is null or bank->>'grader' is distinct from '4'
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
        or (i->'question')-array['type','prompt','body','options','people','records','start','end','minSteps','maxSteps','preview','clues','extended'] <> '{}'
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
    if item->>'group' is distinct from (q->>'start')||'/'||(q->>'end') or (q->>'start') collate "C">=(q->>'end') collate "C" or not (item ?& array['six','members']) or not (q ?& array['people','records','start','end'])
       or q->'minSteps' is distinct from '2'::jsonb or q->'maxSteps' is distinct from '6'::jsonb
       or q-array['people','records','start','end','type','minSteps','maxSteps']<>'{}'
       or q->>'start'=q->>'end'
       or not (q->'people' @> jsonb_build_array(jsonb_build_object('id',q->>'start'),jsonb_build_object('id',q->>'end')))
       or jsonb_typeof(item->'members') is distinct from 'array'
       or exists(select from jsonb_array_elements(item->'members') g where jsonb_typeof(g)<>'array'
         or jsonb_array_length(g)<2 or exists(select from jsonb_array_elements_text(g) m(id)
           where not (q->'people' @> jsonb_build_array(jsonb_build_object('id',m.id)))))
       or n<6 or jsonb_array_length(q->'people')>11 or n>12
       or jsonb_array_length(q->'people')<>(select count(distinct p->>'id') from jsonb_array_elements(q->'people') p)
       or exists(select from jsonb_array_elements(q->'records') r where r->>'body' is null)
       or (select count(distinct p->>'id') from jsonb_array_elements(q->'people') p)<7
       or exists(select from jsonb_array_elements(q->'people') p where p-array['id','name']<>'{}')
       or exists(select from jsonb_array_elements(q->'records') r where r-array['number','date','body','preview']<>'{}')
       or (select count(distinct (coalesce(r->>'date',''),regexp_replace(r->>'body','\s','','g'))) from jsonb_array_elements(q->'records') r)<>n
       or (select count(distinct s) from jsonb_array_elements_text(item->'sources') s)<>n
       or jsonb_array_length(item->'sources')<>n or jsonb_array_length(item->'members')<>n
       or jsonb_array_length(item->'answer')<3 or jsonb_array_length(item->'six')<>11
       or (select count(distinct t.v) from jsonb_array_elements_text(item->'six') with ordinality t(v,j) where j%2=1)<>6
       or class_archive_internal.exam_marks_v3(jsonb_build_array(item,item),jsonb_build_array(item->'answer',item->'six'))
          is distinct from jsonb_build_array(10,greatest(2,jsonb_array_length(item->'answer')-1))
       then raise exception 'Invalid six-step evidence' using errcode='22023'; end if;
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
  if groups<6 then raise exception 'Insufficient distinct routes'; end if;
  perform class_archive_internal.exam_assignment(v,bank->'rules',v);
  stats:=jsonb_build_object('revision',revision,'generated',clock_timestamp(),'diameter',bank->'diameter',
    'seed',bank->'seed','six',item_count,'pending',false,'groups',groups,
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

-- Service-only publication. The same patch function supplies the prospective
-- snapshot and the committed receipt. The rehearsal subtransaction always aborts.
create function public.publish_exam_archive(action text, operation_id uuid default null, changes jsonb default '[]',
    expected text default null, candidate jsonb default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  before_revision text; source jsonb; response jsonb; journal jsonb; changed boolean; pending boolean:=false;
begin
  if action='status' then
    return (select jsonb_build_object('version',version,'current',class_archive_internal.exam_inputs()->>'revision')
      ||coalesce(publication,'{"pending":true}') from class_archive_internal.exam_bank);
  end if;
  if operation_id is null or action not in ('prepare','validate','apply') or action is null then
    raise exception 'Invalid publication'; end if;
  perform pg_advisory_xact_lock(49131,701);
  if exists(select from class_archive_internal.patch_receipts where id=operation_id) then
    journal:=class_archive_internal.apply_class_archive_patch(operation_id,changes);
    return jsonb_build_object('journal',journal,'pending',coalesce((select (publication->>'pending')::boolean from class_archive_internal.exam_bank),false));
  end if;
  before_revision:=class_archive_internal.exam_inputs()->>'revision';
  if action<>'prepare' and before_revision is distinct from expected then
    raise exception 'Archive changed since preparation' using errcode='40001'; end if;
  begin
    journal:=class_archive_internal.apply_class_archive_patch(operation_id,changes);
    source:=class_archive_internal.exam_inputs();
    changed:=before_revision<>source->>'revision';
    if action='prepare' then
      response:=jsonb_build_object('expected',before_revision,'input',case when changed then source end);
    else
      if changed is distinct from (candidate is not null) or
         (changed and (candidate->>'revision') is distinct from (source->>'revision')) then
        raise exception 'Unmatched exam bank' using errcode='40001'; end if;
      if changed then
        begin
          perform public.manage_exam_bank(candidate);
        exception when sqlstate 'P7112' then
          if action='validate' then raise; end if;
          update class_archive_internal.exam_bank
            set publication=coalesce(publication,'{}')||jsonb_build_object('pending',true,'failedAt',clock_timestamp());
          pending:=true;
        end;
      end if;
      response:=jsonb_build_object('journal',journal,'pending',pending);
    end if;
    if action<>'apply' then raise exception using errcode='P7111',message='Rehearsal'; end if;
  exception when sqlstate 'P7111' then
    if response is null then raise; end if;
  end;
  return response;
end $$;
revoke all on function public.publish_exam_archive(text,uuid,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.publish_exam_archive(text,uuid,jsonb,text,jsonb) to service_role;

create function class_archive_internal.exam_draw(v uuid,rules jsonb,salt uuid)
returns jsonb language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare
  allocation text[]; slot int:=0; alternative text;
  section jsonb; chosen jsonb; picked jsonb:='[]';
begin
  allocation:=class_archive_internal.exam_assignment(v,rules,salt);
  for section in select value from jsonb_array_elements(rules) loop
    for idx in 1..(section->>'count')::int loop
      slot:=slot+1;
      select p.item into strict chosen from class_archive_internal.exam_pool p
        where p.version=v and p.kind=section->>'type' and p.grp=allocation[slot]
        order by md5(salt::text||':variant:'||p.grp||':'||p.batch||':'||p.seq) limit 1;
      if chosen ? 'variants' then
        select value into strict alternative from jsonb_array_elements_text(chosen->'variants')
          order by md5(salt::text||':statement:'||value) limit 1;
        chosen:=jsonb_set(chosen-'variants','{question}',replace((chosen->'question')::text,'⟦替换目标⟧',
            substr(to_jsonb(alternative)::text,2,length(to_jsonb(alternative)::text)-2))::jsonb);
      end if;
      picked:=picked||jsonb_build_array(jsonb_set(chosen,'{question,points}',section->'points'));
    end loop;
  end loop;
  return picked;
end $$;
revoke all on function class_archive_internal.exam_draw(uuid,jsonb,uuid) from public,anon,authenticated,service_role;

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
      4,class_archive_internal.exam_now()) returning id into pid;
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
