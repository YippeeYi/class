// Only the trusted maintenance process sees keys. Readers receive SQL projections.
import { createHash,randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { normalizeText } from '../frontend/src/lib/archive.ts'
import { filterProfanity } from '../frontend/src/lib/profanity.ts'
import { buildQuestions } from '../frontend/src/features/quiz/quiz-engine.ts'
import { boundedRoutes,buildGraph,edgeRecords,endpointSearch,evidenceKey,shuffled } from '../frontend/src/features/games/graph.ts'
import { archiveFacts } from '../frontend/src/features/games/guess.ts'
import { recordStableKey } from '../frontend/src/lib/record-identity.ts'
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
  const bySource=new Map(records.map(r=>['record:'+recordStableKey(r),r]))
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
      const key=JSON.stringify([row.archiveId,q.type,q.prompt,projected,answer])
      if(unique.has(key)){skip('duplicate');return}
      unique.set(key,{question,answer,group:row.archiveId,sources:[row.archiveId],...(variants?{variants}:{})})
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
// Independent bounded BFS over only frozen choices, with record indices as answer values.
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
        if(route.length<11)queue.push({id:next,path:[...route,next]})
      }
    }
  }
  return null
}

// Match records to hops, trying alternate sources when the same visible excerpt
// occurs on two edges. The six-step witness must use six distinct records.
function evidence(graph,path,existing,random){
  const rows=new Map(existing)
  const selected=[],owner=new Map()
  const edges=path.slice(1).map((to,i)=>edgeRecords(graph,path[i],to,random)
    .filter(row=>!existing.has(evidenceKey(row))||existing.get(evidenceKey(row))===row)
    .sort((a,b)=>Number(existing.has(evidenceKey(b)))-Number(existing.has(evidenceKey(a)))))
  function assign(i,visited){
    for(const row of edges[i]){
      const key=evidenceKey(row)
      if(visited.has(key))continue
      visited.add(key)
      if(owner.has(key)&&!assign(owner.get(key),visited))continue
      owner.set(key,i)
      selected[i]=row
      return true
    }
    return false
  }
  if(!edges.every((_,i)=>assign(i,new Set())))return null
  for(const row of selected)rows.set(evidenceKey(row),row)
  return {rows,selected}
}

export function verifySix({question:q,members,six}){
  if(!six||six.length!==11)return false
  const people=[q.start,...six.filter((_,i)=>i%2),q.end]
  const indices=six.filter((_,i)=>i%2===0)
  return new Set(people).size===7&&new Set(indices).size===6&&
    people.every(id=>q.people.some(p=>p.id===id))&&
    indices.every((r,i)=>members[r]?.includes(people[i])&&members[r].includes(people[i+1]))
}

function connections(graph,random){
  const list=[],buckets=new Map(),search=new Map()
  let diameter=0
  for(const start of graph.edges.keys()){
    const result=endpointSearch(graph,start)
    search.set(start,result.distances)
    for(const n of result.distances.values())diameter=Math.max(diameter,n)
    for(const [end,d] of result.goals){
      if(start>=end)continue
      if(!buckets.has(d))buckets.set(d,[])
      buckets.get(d).push({start,end,d})
    }
  }
  const pairs=shuffled([...buckets.values()].flat(),random)
  const missed={noSix:0,noDistinctEvidence:0,ambiguousUnion:0}
  for(const {start,end,d} of pairs){
    const used=new Set()
    let found=false,witnessed=false
    const back=search.get(end)
    // The depth bound is the game rule. Lazily search every endpoint until
    // no six-step witness with an independent set of intermediates remains.
    for(const long of boundedRoutes(graph,start,end,6,back,random,used)){
      if(long.some(id=>used.has(id)))continue
      found=true
      const witness=evidence(graph,long,new Map(),random)
      if(!witness)continue
      witnessed=true
      let rows=witness.rows
      const ids=new Set(long)
      const selected=new Set([JSON.stringify(long)])
      const add=path=>{
        if(selected.has(JSON.stringify(path))||new Set([...ids,...path]).size>11)return false
        const next=evidence(graph,path,rows,random)
        if(!next||next.rows.size>12)return false
        selected.add(JSON.stringify(path))
        rows=next.rows
        for(const id of path)ids.add(id)
        return true
      }
      function include(length){
        for(const path of boundedRoutes(graph,start,end,length,back,random)){
          if(add(path))return true
        }
        return false
      }
      if(d<6&&!include(d))continue
      // Prefer an alternative shortest path before filling with detours.
      if(d>=4&&d<6)include(d)
      for(let k=d+1;k<6 && rows.size<10;k++)include(k)
      if((d<4&&rows.size<10)||d===6)include(d)
      const fixed=shuffled(rows.values(),random)
      const question={type:'links',start,end,minSteps:2,maxSteps:6,
        people:shuffled(ids,random).map(id=>option(graph.names.get(id))),
        records:fixed.map((r,i)=>({number:i+1,date:r.date,...content(connectionPreview(r.content))}))}
      const item={question,group:[start,end].join('/'),sources:fixed.map(r=>r.archiveId),
        members:fixed.map(row=>[...ids].filter(id=>graph.appearances.get(id)?.includes(row))),
        six:witness.selected.flatMap((r,i)=>[String(fixed.indexOf(r)),long[i+1]]).slice(0,-1)}
      const answer=shortestPath(item)
      if(!answer||answer.length!==2*d-1||!verifySix(item))continue
      list.push({...item,answer})
      for(const id of long.slice(1,-1))used.add(id)
    }
    if(!used.size)missed[!found?'noSix':!witnessed?'noDistinctEvidence':'ambiguousUnion']++
  }
  if(list.length<6)throw Error('Insufficient distinct six-step connections')
  return {list,diameter,eligible:pairs.length,missed}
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
      const sources=groups.flatMap((fs,t)=>fs.flatMap(f=>f.evidence.get(targets[t]).map(r=>r.archiveId)))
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
  const rows=input.records.filter(r=>r.archiveId&&r.chapter==='main'&&r.hidden===false && r.content)
  const ids=new Set(rows.flatMap(r=>extractParticipantIds(r.content)))
  const people=input.people.filter(p=>p.name && (ids.has(p.id)||ids.has(p.archiveId)))
  const graph=buildGraph(rows,people,false)
  const report={skipped:{}}
  const facts=archiveFacts(rows,input.people)
  const seen=new Set()
  const pairs=pairings(facts,random,report,seen)
  const {list,diameter,eligible,missed}=connections(graph,random)
  report.endpoints={eligible,missed}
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
  return {version:randomUUID(),revision:input.revision,grader:4,diameter,seed,rules:blueprint,items,report:{...report,stats:statistics(items)}}
}

function adminRpc(request,fn,body){
  return request('/rest/v1/rpc/'+fn,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
}

// Batches bound transport size only. Activation checks the complete sequence,
// source revision, coverage and global allocation before flipping the version.
export async function stageBank(request,bank){
  const {items,report,...header}=bank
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
  return {...header,batches,total:items.length}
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
  const {version,current,revision,generated,diameter,six,counts,distances,pending}=status
  return {version,current,revision,generated,diameter,six,counts,distances,pending:pending||revision!==current}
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
