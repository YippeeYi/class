// Only the trusted maintenance process sees keys. Readers receive SQL projections.
import { createHash,randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { normalizeText } from '../frontend/src/lib/archive.ts'
import { filterProfanity } from '../frontend/src/lib/profanity.ts'
import { buildQuestions } from '../frontend/src/features/quiz/quiz-engine.ts'
import { branches,buildGraph,edgeRecords,endpointSearch,evidenceKey,shuffled } from '../frontend/src/features/games/graph.ts'
import { archiveFacts } from '../frontend/src/features/games/guess.ts'
import { gameRecords } from '../frontend/src/lib/record-stream.ts'
import { gameSourceKey } from '../frontend/src/lib/record-identity.ts'
import { parseQuizMarkup, previewText, connectionPreview, extractParticipantIds } from '../frontend/src/lib/markup.ts'
import { createAdminRequest, loadAdminDotEnv } from './admin-runtime.mjs'

export const blueprint = [
  { type:'choice', count:8, points:5 }, { type:'judge', count:2, points:5 },
  { type:'fill', count:2, points:5 }, { type:'links', count:2, points:10 },
  { type:'pair', count:2, points:10 },
]

// Blanks in the free quiz retain local answers for feedback. A paper never may.
function freeze(nodes) {
  return nodes.map(n=>{
    if(n.type==='blank')return {type:'text',value:'____'}
    if(n.type==='style')return {...n,children:freeze(n.children)}
    if(n.type==='table')return {...n,rows:n.rows.map(row=>row.map(freeze))}
    return n
  })
}
function content(nodes){
  const body=previewText(nodes)
  return nodes.some(n=>n.type!=='text') ? {body,preview:nodes} : {body}
}

// A wrong statement stores a safe substitution site and its distinct
// alternatives once. Only the sampled text enters the frozen question.
const slot='⟦替换目标⟧'
function ordinary(records,people,random,report) {
  const bySource=new Map(records.map(r=>[gameSourceKey(r),r]))
  const unique=new Map()
  const templates=buildQuestions(records,people,[],false,random)
  report.free=statistics(templates.map(q=>({question:q,sources:[q.sourceId],group:q.sourceId})))
  const skip=reason=>{report.skipped[reason]=(report.skipped[reason]??0)+1}
  for(const q of templates){
    const row=bySource.get(q.sourceId)
    if(!row||!q.answer.trim()||/\[\[|\]\]/.test(q.body)){skip('invalid');continue}
    const nodes=freeze(parseQuizMarkup(q.markupBody||q.body,q.blankReference))
    function add(parts,answer,variants){
      const projected=content(parts)
      const question={type:q.type,prompt:q.prompt,...projected,options:q.choices}
      if(q.type==='fill')question.extended=true
      const key=JSON.stringify([q.sourceId,q.type,q.prompt,projected,answer])
      if(unique.has(key)){skip('duplicate');return}
      unique.set(key,{question,answer,group:q.sourceId,sources:[q.sourceId],...(variants?{variants}:{})})
    }
    const body=previewText(nodes)
    if(q.blankReference&&(!body.includes('____')||!body.replaceAll('____','').trim())){skip('noIndependentBlank');continue}
    if(q.type==='fill' && q.content==='author'&&!/^[a-z]+$/i.test(row.author)){skip('nonInitials');continue}
    if(q.type==='fill' && (q.answer.length>8192)){skip('wireFormat');continue}
    if(q.content==='date' && body.includes(q.answer)){skip('visibleDate');continue}
    if(q.sideText)nodes.push({type:'text',value:'\n记录人　'+q.sideText})
    const answer=q.choices.length?String(q.choices.indexOf(q.answer)):q.answer
    if(answer==='-1'){skip('missingAnswer');continue}
    add(nodes,answer)
    const t=q.judgeTemplate
    if(!t||body.includes(slot))continue
    const parts=t.kind==='author'?[...nodes.slice(0,-1),{type:'text',value:'\n记录人　'+slot}]:
      freeze(parseQuizMarkup(t.originalMarkup,{...t.marker,kind:t.content,replacement:slot}))
    const prompt=previewText(parts)
    if(!prompt.includes(slot)){skip('noVisibleSubstitution');continue}
    const variants=t.alternatives.filter(value=>value&&!value.includes(slot)&&
      (t.kind==='author'||!t.truths.has(normalizeText(filterProfanity(prompt.replaceAll(slot,()=>value))))))
    if(variants.length)add(parts,'1',variants)
    else skip('noUnambiguousReplacement')
  }
  return [...unique.values()]
}

export function statistics(items){
  return Object.fromEntries(blueprint.map(({type})=>{
    const subset=items.filter(i=>i.question.type===type)
    return [type,{templates:subset.length,groups:new Set(subset.map(i=>i.group)).size,
      variants:subset.reduce((n,i)=>n+(i.variants?.length??1),0),sources:new Set(subset.flatMap(i=>i.sources)).size}]
  }))
}

const option = p=>({id:p.id,name:p.name})
// Project only real record/person incidences. A shortest path cannot need the
// same record twice: the clique between its first and last users is shorter.
export function shortestPath({question:q,members}) {
  const queue=[{id:q.start,path:[]}]
  const seen=new Set([q.start])
  for(const {id,path} of queue){
    for(const [index,group] of members.entries()){
      if(!group.includes(id))continue
      for(const next of group){
        if(seen.has(next)||!q.people.some(p=>p.id===next))continue
        const route=[...path,String(index)]
        if(next===q.end)return route
        seen.add(next)
        queue.push({id:next,path:[...route,next]})
      }
    }
  }
  return null
}

// Augment a matching between hops and stable record IDs. An existing record
// may serve other trails, never two hops of the same trail.
export function assignEvidence(graph,path,random=Math.random,existing=new Map()){
  if(new Set(path).size!==path.length)return null
  const edges=path.slice(1).map((to,i)=>edgeRecords(graph,path[i],to,random)
    .filter(r=>!existing.has(evidenceKey(r))||existing.get(evidenceKey(r))===r)
    .sort((a,b)=>Number(existing.has(evidenceKey(b)))-Number(existing.has(evidenceKey(a)))))
  const selected=[],owner=new Map()
  function assign(i,visited){
    for(const row of edges[i]){
      const key=gameSourceKey(row)
      if(visited.has(key))continue
      visited.add(key)
      if(owner.has(key)&&!assign(owner.get(key),visited))continue
      owner.set(key,i)
      selected[i]=row
      return true
    }
    return false
  }
  return edges.every((_,i)=>assign(i,new Set()))?selected:null
}

export function verifyRoutes(item){
  const {question:q,members,answer,paths,sources,distance}=item
  if(!paths?.length||new Set(sources).size!==q.records.length||distance<2||distance>q.maxSteps||
    new Set(sources).size!==members.length||sources.length!==members.length||
    shortestPath(item)?.length!==2*distance-1||answer.length!==2*distance-1)return false
  const first=new Set(),last=new Set(),records=new Set(),people=new Set()
  for(const path of [answer,...paths]){
    const ids=[q.start,...path.filter((_,i)=>i%2),q.end]
    const indices=path.filter((_,i)=>!(i%2))
    if(indices.length!==ids.length-1||new Set(ids).size!==ids.length||
       new Set(indices).size!==indices.length||!ids.every(id=>q.people.some(p=>p.id===id))||
       !indices.every((r,i)=>members[r]?.includes(ids[i])&&members[r].includes(ids[i+1])))return false
    first.add(ids[1]);last.add(ids.at(-2))
    ids.forEach(id=>people.add(id))
    indices.forEach(i=>records.add(i))
  }
  return first.size>=2&&last.size>=2&&records.size===members.length&&people.size===q.people.length
}

// Grow a real detour by subdividing edges. Re-match the entire trail on each
// insertion, since an apparent triangle can be just one shared document.
function extend(graph,seed,limit,random){
  let route=seed
  while(route.length-1<limit){
    let found=false
    for(const i of shuffled(route.slice(1).keys(),random)){
      const adjacent=graph.edges.get(route[i])
      for(const id of shuffled(adjacent.keys(),random)){
        if(route.includes(id)||!graph.edges.get(id).has(route[i+1]))continue
        const next=[...route.slice(0,i+1),id,...route.slice(i+1)]
        if(!assignEvidence(graph,next,random))continue
        route=next;found=true;break
      }
      if(found)break
    }
    if(!found)break
  }
  return route
}

function candidates(forward,reverse,random){
  const collect=(map,flip)=>shuffled(map.values(),random).map(options=>{
    const steps=shuffled(options,random).sort((a,b)=>a.length-b.length)[0]
    const ids=[steps[0].from,...steps.map(s=>s.to)]
    return flip?ids.reverse():ids
  })
  const routes=[...collect(forward,false),...collect(reverse,true)]
  return [...new Map(routes.map(p=>[JSON.stringify(p),p])).values()]
}

function panel(graph,primary,others,diameter,random){
  const start=primary[0],end=primary.at(-1),distance=primary.length-1
  const rows=new Map(),people=new Set(),trails=[],selected=new Set()
  const first=new Set(),last=new Set()
  const add=(path,required=false)=>{
    const key=JSON.stringify(path)
    if(selected.has(key))return false
    const fixed=assignEvidence(graph,path,random,rows)
    if(!fixed||new Set(fixed.map(evidenceKey)).size!==fixed.length)return false
    if(!required&&(new Set([...people,...path]).size>Math.max(11,distance+3)||
       new Set([...rows.values(),...fixed]).size>Math.max(12,distance+4)))return false
    for(const row of fixed)rows.set(evidenceKey(row),row)
    for(const id of path)people.add(id)
    first.add(path[1]);last.add(path.at(-2))
    selected.add(key);trails.push({path,fixed})
    return true
  }
  if(!add(primary,true))return null
  for(const path of others){
    if(first.size>1&&last.size>1)break
    if((first.size<2&&!first.has(path[1]))||(last.size<2&&!last.has(path.at(-2))))add(path,true)
  }
  if(first.size<2||last.size<2)return null
  // The display budget controls optional material only. D limits answers,
  // never evidence. Keep room for an extra route when d equals D.
  // Merge more short witnesses before adding a detour instead of generating
  // many almost-identical panels for the same start or end.
  for(const path of others){
    if(distance===diameter||rows.size>=7)break
    add(path)
  }
  const seed=trails[1].path
  const limit=Math.max(distance+2,5+Math.floor(random()*4))
  // A diameter-length shortest route can still support longer distractors.
  // Try smaller insertions if the longest extension would overflow the board.
  let extended=false
  for(const route of [seed,primary]){
    for(let length=limit;length>Math.max(distance,route.length-1);length--){
      const long=extend(graph,route,length,random)
      if(long.length===route.length)break
      if(add(long)){extended=true;break}
    }
    if(extended)break
  }
  for(const path of others){
    if(rows.size>=12)break
    add(path)
  }
  const fixed=shuffled(rows.values(),random)
  const question={type:'links',start,end,minSteps:2,maxSteps:diameter,distinctRecords:true,
    people:shuffled(people,random).map(id=>option(graph.names.get(id))),
    records:fixed.map((r,i)=>({number:i+1,date:r.date,...content(connectionPreview(r.content))}))}
  const [answer,...paths]=trails.map(t=>t.fixed.flatMap((r,i)=>[String(fixed.indexOf(r)),t.path[i+1]]).slice(0,-1))
  const item={question,group:[start,end].join('/'),sources:fixed.map(gameSourceKey),
    members:fixed.map(row=>[...people].filter(id=>graph.appearances.get(id)?.includes(row))),
    distance,answer,paths}
  return verifyRoutes(item)?item:null
}

export function connections(graph,random=Math.random){
  const list=[],pairs=[],lengths={},missed={start:0,end:0,both:0,unresolved:0}
  let diameter=0,over=0,covered=0
  for(const start of graph.edges.keys()){
    const result=endpointSearch(graph,start)
    for(const n of result.distances.values())diameter=Math.max(diameter,n)
    for(const [end,d] of result.goals)if(start<end)pairs.push({start,end,d})
  }
  for(const {start,end,d} of pairs){
    const left=branches(graph,start,end),right=branches(graph,end,start)
    if(left.size<2||right.size<2){
      missed[left.size<2?(right.size<2?'both':'start'):'end']++
      continue
    }
    const paths=candidates(left,right,random)
    const primary=paths.find(p=>p.length===d+1)
    if(!primary){missed.unresolved++;continue}
    const pending=new Set(paths.filter(p=>p!==primary))
    const seen=new Set()
    // Each new panel prioritises a branch not yet represented. Overlap is
    // allowed, but order alone never qualifies as a distinct panel.
    while(pending.size){
      const next=pending.values().next().value
      pending.delete(next)
      const gain=p=>Number(p[1]!==primary[1])+Number(p.at(-2)!==primary.at(-2))
      const others=[next,...paths.filter(p=>p!==next&&p!==primary).sort((a,b)=>
        Number(pending.has(b))-Number(pending.has(a))||gain(b)-gain(a))]
      const item=panel(graph,primary,others,diameter,random)
      if(!item)continue
      const ids=item.question.people.map(p=>p.id).sort()
      const key=JSON.stringify([ids,[...item.sources].sort()])
      if(seen.has(key))continue
      seen.add(key)
      for(const p of pending)if(p.every(id=>ids.includes(id))&&p.slice(1).every((to,i)=>
        item.members.some(g=>g.includes(to)&&g.includes(p[i]))))pending.delete(p)
      for(const path of item.paths){
        const n=(path.length+1)/2
        lengths[n]=(lengths[n]??0)+1
        if(n>diameter)over++
      }
      list.push(item)
    }
    if(seen.size)covered++
    else missed.unresolved++
  }
  return {list,diameter,eligible:pairs.length,covered,missed,lengths,over}
}

// Enumerate injections, not just three independent best matches.
export function assignments(people,groups){
  const options=groups.map(group=>people.filter(p=>group.every(f=>f.evidence.has(p))))
  const answers=[]
  for(const a of options[0])for(const b of options[1])for(const c of options[2]){
    if(a!==b&&b!==c&&a!==c)answers.push([a,b,c])
  }
  return answers
}

// A six-person board fits in one byte. Intersect masks before enumerating
// assignments, keeping all eligible facts independent of the free-game menu.
function pairings({students,facts},random,report,previous){
  const items=[]
  if(students.length<5)return items
  const pool=shuffled(students,random)
  const clues=facts.filter(f=>f.category!=='profile'&&f.evidence.size>1)
  const byPerson=new Map(pool.map(p=>[p,clues.filter(f=>f.evidence.has(p))]))
  const categories=new Map(pool.map(p=>[p,new Set(byPerson.get(p).map(f=>f.category))]))
  const size=Array.from({length:64},(_,i)=>i.toString(2).replaceAll('0','').length)
  const masks=new Map(pool.map(p=>[p,new Set(byPerson.get(p))]))
  const index=new Map(clues.map((f,i)=>[f,i]))
  const rows=new Map(pool.map(p=>[p,Uint8Array.from(clues,f=>Number(masks.get(p).has(f)))]))
  let eligible=0,impossible=0,panels=0
  for(let i=0;i<pool.length;i++)for(let j=i+1;j<pool.length;j++)for(let k=j+1;k<pool.length;k++){
    eligible++
    const key='pair:'+[pool[i].id,pool[j].id,pool[k].id].sort().join('/')
    if(previous.has(key))continue
    const targets=shuffled([pool[i],pool[j],pool[k]],random)
    const fields=targets.map(p=>byPerson.get(p))
    const sets=targets.map(p=>categories.get(p))
    // Each answer needs two categories, but at most two contact clues may
    // appear across the board. If all three require one, no panel can work.
    if(sets.some(s=>s.size<2)||sets.every(s=>s.size===2&&s.has('contact'))||
        new Set([...sets[0],...sets[1],...sets[2]]).size<4){
      impossible++
      continue
    }
    const others=shuffled(pool.filter(p=>!targets.includes(p)),random)
    const answer=targets.map(p=>p.id)
    const group=key
    const used=new Set()
    const active=new Uint8Array(clues.length)
    // A second clue set must introduce fresh non-contact evidence for all
    // three targets. Do not multiply equivalent boards by swapping names.
    for(let n=0;n<others.length;n++){
      const people=[...targets,...Array.from({length:Math.min(others.length,3)},(_,b)=>others[(n+b)%others.length])]
      panels++
      active.fill(0)
      for(const [bit,p] of people.entries()){
        const row=rows.get(p)
        for(let z=0;z<row.length;z++)active[z]|=row[z]<<bit
      }
      const groups=[]
      for(const fs of fields){
        const group=[]
        let match=(1<<people.length)-1
        const offset=Math.floor(random()*fs.length)
        const eligible=[]
        for(let b=0;b<fs.length;b++){
          const f=fs[(offset+b)%fs.length],bits=active[index.get(f)]
          if(size[bits]>=2&&size[bits]<=people.length-2&&!used.has(f))eligible.push(f)
        }
        eligible.sort((a,b)=>Number(a.category==='contact')-Number(b.category==='contact'))
        for(const f of eligible){
          const bits=active[index.get(f)]
          if(group.some(g=>g.category===f.category))continue
          if((bits&match)===match)continue
          group.push(f);match&=bits
          if(size[match]===1||group.length===3)break
        }
        if(group.length<2)break
        groups.push(group)
      }
      if(groups.length!==3)continue
      const flat=groups.flat()
      if(new Set(flat.map(f=>f.category)).size<4||flat.filter(f=>f.category==='contact').length>2)continue
      const displayed=shuffled(people,random)
      const solutions=assignments(displayed,groups)
      if(solutions.length!==1||solutions[0].some((p,t)=>p!==targets[t]))continue
      for(const f of flat)if(f.category!=='contact')used.add(f)
      const sources=groups.flatMap((fs,t)=>fs.flatMap(f=>f.evidence.get(targets[t]).map(gameSourceKey)))
      const question={type:'pair',people:displayed.map(option),clues:groups.map(fs=>fs.map(f=>f.text))}
      items.push({question,answer,group,sources:[...new Set(sources)]})
      if(fields.some(fs=>!fs.some(f=>!used.has(f)&&f.category!=='contact')))break
    }
  }
  for(const item of items)previous.add(item.group)
  report.triples={eligible,covered:previous.size,impossible,unresolved:eligible-previous.size-impossible,panels:panels+(report.triples?.panels??0)}
  return items
}

export function compileBank(input,random,passes){
  const seed=createHash('sha256').update(JSON.stringify(input)).digest('hex')
  let state=Number.parseInt(seed.slice(0,8),16)
  random??=()=>((state=(Math.imul(1664525,state)+1013904223)>>>0)/4294967296)
  const rows=gameRecords(input.records).filter(r=>r.archiveId&&r.hidden===false)
  const ids=new Set(rows.flatMap(r=>extractParticipantIds(r.content)))
  const people=input.people.filter(p=>p.name && (ids.has(p.id)||ids.has(p.archiveId)))
  const graph=buildGraph(rows,people,false)
  const report={skipped:{}}
  const facts=archiveFacts(rows,input.people)
  const seen=new Set()
  const pairs=pairings(facts,random,report,seen)
  // Route search must not perturb the random stream for unrelated sections.
  const checkpoint=state
  const {list,diameter,...endpoints}=connections(graph,random)
  state=checkpoint
  report.endpoints=endpoints
  const incidence={}
  for(const [id,records] of graph.appearances)for(const row of records)(incidence[gameSourceKey(row)]??=[]).push(id)
  const common=ordinary(rows,people,random,report)
  // Increasing the effort replays the exact same prefix before resuming
  // unresolved triples. Extra passes never displace an accepted panel.
  passes??=Math.max(1,Math.ceil(Math.log2(facts.students.length)))
  report.passes=1
  while(report.passes<passes&&report.triples?.unresolved){
    const more=pairings(facts,random,report,seen)
    for(const item of more)pairs.push(item)
    report.passes++
  }
  const items=[...common,...list,...pairs]
  for(const section of blueprint){
    if(new Set(items.filter(i=>i.question.type===section.type).map(i=>i.group)).size<section.count)
      throw Error('Insufficient distinct sources for '+section.type)
  }
  return {version:randomUUID(),revision:input.revision,grader:5,certification:1,diameter,incidence,seed,rules:blueprint,items,report:{...report,stats:statistics(items)}}
}

function adminRpc(request,fn,body){
  return request('/rest/v1/rpc/'+fn,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
}

// Batches bound transport size only. Activation checks the complete sequence,
// source revision, coverage and global allocation before flipping the version.
export async function stageBank(request,bank){
  const {items,report,incidence,...header}=bank
  let batches=0,chunk=[],bytes=0
  const flush=async()=>{
    const part={...header,batch:batches,items:chunk}
    if(await adminRpc(request,'manage_exam_bank',{bank:part})!==header.version)throw Error('Unexpected batch receipt')
    batches++;chunk=[];bytes=0
  }
  for(const item of items){
    const size=Buffer.byteLength(JSON.stringify(item))+1
    if(chunk.length&&bytes+size>1_048_576)await flush()
    chunk.push(item);bytes+=size
  }
  if(chunk.length)await flush()
  return {...header,incidence,batches,total:items.length}
}

// Rehearse against the database's exact post-patch projection before uploading media.
// Only the committed archive receipt is stored locally, never the answer key.
export async function preparePublication(request,{operation_id,changes}){
  const publish=(action,extra)=>adminRpc(request,'publish_exam_archive',{operation_id,changes,action,...extra})
  const prepared=await publish('prepare')
  if(prepared.journal)return ()=>prepared
  const candidate=prepared.input?await stageBank(request,compileBank(prepared.input)):null
  const payload={expected:prepared.expected,candidate}
  await publish('validate',payload)
  return ()=>publish('apply',payload)
}

export async function bankStatus(request,retry=false){
  const read=()=>adminRpc(request,'publish_exam_archive',{action:'status'})
  let status=await read()
  if(retry&&(!status||status.pending||status.revision!==status.current)){
    const bank=await stageBank(request,compileBank(await adminRpc(request,'manage_exam_bank',{bank:null})))
    if(await adminRpc(request,'manage_exam_bank',{bank})!==bank.version)throw Error('Unexpected bank version')
    status=await read()
  }
  if(!status)return {pending:true}
  const {version,current,revision,generated,diameter,certified,counts,distances,pending}=status
  return {version,current,revision,generated,diameter,certified,counts,distances,pending:pending||revision!==current}
}

// Exact, exponential diagnostic. Prune disconnected residual branches. Never run during publication.
function longestSimplePath({edges}){
  const used=new Set()
  let best=0
  function visit(id){
    used.add(id)
    best=Math.max(best,used.size-1)
    const reachable=new Set([id])
    for(const p of reachable)for(const next of edges.get(p).keys())if(!used.has(next))reachable.add(next)
    if(used.size+reachable.size-2>best){
      const options=[...edges.get(id).keys()].filter(p=>!used.has(p))
      options.sort((a,b)=>edges.get(a).size-edges.get(b).size)
      for(const p of options)visit(p)
    }
    used.delete(id)
  }
  for(const id of edges.keys())visit(id)
  return best
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  if(process.argv.length>3 || (process.argv[2] && !['--install','--longest'].includes(process.argv[2])))throw Error('Expected --install, --longest or no arguments')
  await loadAdminDotEnv(process.cwd())
  const {SUPABASE_URL:url,SUPABASE_SERVICE_ROLE_KEY:serviceRoleKey}=process.env
  if(!url||!serviceRoleKey)throw Error('Missing local admin configuration')
  const request=createAdminRequest({url,serviceRoleKey})
  const rpc=body=>request('/rest/v1/rpc/manage_exam_bank',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  const input=await rpc({bank:null})
  if(process.argv[2]==='--longest'){
    console.log('Longest simple path',longestSimplePath(buildGraph(input.records,input.people,false)))
    process.exit(0)
  }
  const passes=process.env.CLASS_PAIR_PASSES?Number(process.env.CLASS_PAIR_PASSES):undefined
  if(passes!==undefined&&(!Number.isSafeInteger(passes)||passes<1))throw Error('Expected positive CLASS_PAIR_PASSES')
  const bank=compileBank(input,undefined,passes)
  console.log('Candidate bank',bank.version,bank.items.length,bank.report)
  if(process.argv[2]==='--install'){
    const result=await rpc({bank:await stageBank(request,bank)})
    if(result!==bank.version)throw Error('Unexpected bank version')
    console.log('Installed for future papers only.')
  }
}
