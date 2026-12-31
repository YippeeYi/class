-- Main UUIDs retain their historical meaning. Other entities are qualified,
-- so a hidden or removed record cannot be replaced by a different table's row.
create view class_archive_internal.exam_sources with (security_invoker=true) as
  select case chapter when 'continuation' then 'continuation:' else '' end||archive_id::text as source,
    archive_id, 'record'::text as entity, chapter,record_kind,author,record_date as event_date,content
  from public.class_records where archive_id is not null and not hidden and chapter in ('main','continuation')
  union all
  select 'message:'||archive_id::text,archive_id,'message',null,null,author,null,content
  from public.class_page_messages where archive_id is not null and not hidden
  union all
  select 'supplement:'||archive_id::text,archive_id,'supplement',null,null,author,event_date,content
  from public.class_page_supplements where archive_id is not null and not hidden;
revoke all on class_archive_internal.exam_sources from public,anon,authenticated,service_role;

create or replace function class_archive_internal.exam_inputs() returns jsonb
language sql stable set search_path=pg_catalog,pg_temp as $$
  with snapshot as (
    select jsonb_build_object('records',(select jsonb_agg(jsonb_build_object(
        'id',source,'archiveId',archive_id,'recordType',entity,'content',content,'recordKind',record_kind,
        'chapter',chapter,'author',coalesce(author,''),'date',coalesce(event_date,''),'hidden',false)
        order by source) from class_archive_internal.exam_sources),
      'people',(select jsonb_agg(jsonb_build_object('id',id,'archiveId',archive_id,'name',name,
        'alias',alias,'aliases',aliases,'role',coalesce(role,'student')) order by id) from public.class_people)) as data
  )
  select data||jsonb_build_object('revision',encode(sha256(convert_to(data::text,'UTF8')),'hex')) from snapshot
$$;

create or replace function class_archive_internal.exam_visible(items jsonb)
returns boolean language sql stable set search_path=pg_catalog,pg_temp as $$
  select not exists (
    select from jsonb_array_elements(items) i, jsonb_array_elements_text(i->'sources') s
    where not exists (select from class_archive_internal.exam_sources r where r.source=s))
$$;

create or replace function class_archive_internal.exam_network_valid(v uuid, bank jsonb)
returns boolean language plpgsql stable set search_path=pg_catalog,pg_temp as $$
declare
  incidence jsonb:=bank->'incidence'; edges jsonb; origin text; distances jsonb;
  diameter int:=0; network jsonb:='{}';
begin
  if jsonb_typeof(incidence) is distinct from 'object' or exists(
    select from jsonb_each(incidence) e(id,ids)
    left join class_archive_internal.exam_sources r on r.source=e.id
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
      select v,part,bank->>'revision',checksum,array_agg(distinct split_part(src,':',-1)::uuid)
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
    or exists(select from (
        select distinct src from class_archive_internal.exam_pool p,
          jsonb_array_elements_text(p.item->'sources') s(src) where p.version=v
      ) refs where not exists(select from class_archive_internal.exam_sources r where r.source=refs.src))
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
    'seed',bank->'seed','certified',item_count,'certification',1,'scope',2,'grader',5,'pending',false,'groups',groups,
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

notify pgrst,'reload schema';
