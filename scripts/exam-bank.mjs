// Only the trusted maintenance process sees keys. Readers receive SQL projections.
import { createHash,randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { buildQuestions, pickQuestion } from '../frontend/src/features/quiz/quiz-engine.ts'
import { boundedRoutes,buildGraph,edgeRecords,endpointSearch,evidenceKey,shuffled } from '../frontend/src/features/games/graph.ts'
import { archiveFacts, balancedFacts } from '../frontend/src/features/games/guess.ts'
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

function ordinary(records,people,random) {
  const bySource = new Map(records.map(r=>['record:'+recordStableKey(r),r]))
  return buildQuestions(records,people,[],false,random).flatMap(template=>{
    const q=pickQuestion([template],random)
    const row=bySource.get(q.sourceId)
    if(!row || q.body.length<9 || q.body.length>420 || !q.answer.trim() ||
       q.answer.length>64 || q.choices.some(s=>s.length>80) || /\[\[|\]\]/.test(q.body))return []
    const nodes=freeze(parseQuizMarkup(q.markupBody||q.body,q.blankReference))
    if(q.sideText)nodes.push({type:'text',value:'\n记录人　'+q.sideText})
    const projected=content(nodes)
    const body=projected.body
    if(q.blankReference&&(!body.includes('____')||body.includes(q.answer)))return []
    if(q.type==='fill' && q.content==='author' && !/^[a-z]{2,8}$/i.test(row.author))return []
    if(q.content==='date' && body.includes(q.answer))return []
    const question={type:q.type,prompt:q.prompt,...projected,options:q.choices}
    const answer=q.choices.length ? String(q.choices.indexOf(q.answer)) : q.answer
    if(answer==='-1')return []
    return [{question,answer,group:row.archiveId,sources:[row.archiveId]}]
  })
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
  const selected=[], used=new Set()
  let budget=256
  const edges=path.slice(1).map((to,i)=>edgeRecords(graph,path[i],to,random)
    .sort((a,b)=>Number(existing.has(evidenceKey(b)))-Number(existing.has(evidenceKey(a)))))
  function visit(i){
    if(i===edges.length)return true
    for(const row of edges[i]){
      if(--budget<0)return false
      const key=evidenceKey(row),old=rows.get(key)
      if(used.has(key)||(old&&old!==row))continue
      used.add(key);rows.set(key,row);selected.push(row)
      if(visit(i+1))return true
      selected.pop();used.delete(key)
      if(!old)rows.delete(key)
    }
    return false
  }
  return visit(0)?{rows,selected}:null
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
  // Sample without replacement. Give each distance a first draw, then weight
  // by the square root of its population so rare endpoints do not dominate.
  const pairs=[...buckets.values()].flatMap(pool=>shuffled(pool,random)
    .map((pair,i)=>({...pair,order:i/Math.sqrt(pool.length)}))).sort((a,b)=>a.order-b.order)
  for(const {start,end,d} of pairs.slice(0,1200)){
    const trails=[]
    for(let k=d;k<=6;k++)trails.push(...boundedRoutes(graph,start,end,k,search.get(end),random))
    const best=trails.filter(p=>p.length===d+1)
    for(const long of trails.filter(p=>p.length===7).slice(0,8)){
      const witness=evidence(graph,long,new Map(),random)
      if(!witness)continue
      const chosen=[long]
      let rows=witness.rows
      const ids=new Set(long)
      const add=path=>{
        if(chosen.includes(path))return false
        const next=evidence(graph,path,rows,random)
        if(!next)return false
        if(next.rows.size>12||new Set([...ids,...path]).size>11)return false
        chosen.push(path);rows=next.rows
        for(const id of path)ids.add(id)
        return true
      }
      if(d<6&&!best.some(add))continue
      while(chosen.length<5){
        const diversity=p=>Number(!chosen.some(c=>c.length===p.length))*8+
          Number(!chosen.some(c=>c[1]===p[1]))*4+p.filter(id=>!ids.has(id)).length
        if(!trails.sort((a,b)=>diversity(b)-diversity(a)).some(add))break
        if(rows.size>=10)break
      }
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
      break
    }
    if(list.length>=120)break
  }
  if(list.length<6)throw Error('Insufficient distinct six-step connections')
  return {list,diameter}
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

function pairings({students,facts},random){
  const items=new Map()
  if(students.length<5)return []
  for(let draw=0;draw<240&&items.size<40;draw++){
    const people=shuffled(students,random).slice(0,6)
    // A frozen clue must have a record source. Profile-only hints belong to free play.
    const questions=balancedFacts(people,facts.filter(f=>f.category!=='profile'),random)
    const eligible=people.map(p=>{
      const group=[]
      let matching=people
      for(const f of shuffled(questions,random)){
        if(group.some(g=>g.category===f.category))continue
        if(!f.evidence.has(p))continue
        const next=matching.filter(x=>f.evidence.has(x))
        if(next.length<matching.length){
          group.push(f)
          matching=next
        }
        if(matching.length===1||group.length===3)break
      }
      return group
    }).filter(g=>g.length>=2)
    if(eligible.length<3)continue
    const groups=shuffled(eligible,random).slice(0,3)
    const clues=groups.flat()
    if(new Set(clues.map(f=>f.category)).size<4 || clues.filter(f=>f.category==='contact').length>2)continue
    const solutions=assignments(people,groups)
    if(solutions.length!==1)continue
    const answer=solutions[0].map(p=>p.id)
    const group='pair:'+answer.slice().sort().join('/')
    const sources=groups.flatMap((fs,i)=>fs.flatMap(f=>f.evidence.get(solutions[0][i]).map(r=>r.archiveId)))
    const question={type:'pair',people:people.map(option),clues:groups.map(fs=>fs.map(f=>f.text))}
    items.set(group,{question,answer,group,sources:[...new Set(sources)]})
  }
  return [...items.values()]
}

export function compileBank(input,random){
  const seed=createHash('sha256').update(JSON.stringify(input)).digest('hex')
  let state=Number.parseInt(seed.slice(0,8),16)
  random??=()=>((state=(Math.imul(1664525,state)+1013904223)>>>0)/4294967296)
  const rows=input.records.filter(r=>r.archiveId&&r.chapter==='main'&&r.hidden===false && r.content)
  const ids=new Set(rows.flatMap(r=>extractParticipantIds(r.content)))
  const people=input.people.filter(p=>p.name && (ids.has(p.id)||ids.has(p.archiveId)))
  const graph=buildGraph(rows,people,false)
  const pairs=pairings(archiveFacts(rows,input.people),random)
  const {list,diameter}=connections(graph,random)
  const items=[...ordinary(rows,people,random),...list,...pairs]
  for(const section of blueprint){
    if(new Set(items.filter(i=>i.question.type===section.type).map(i=>i.group)).size<section.count)
      throw Error('Insufficient distinct sources for '+section.type)
  }
  return {version:randomUUID(),revision:input.revision,grader:3,diameter,seed,rules:blueprint,items}
}

function adminRpc(request,fn,body){
  return request('/rest/v1/rpc/'+fn,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
}

// Rehearse against the database's exact post-patch projection before uploading media.
// Only the committed archive receipt is stored locally, never the answer key.
export async function preparePublication(request,{operation_id,changes}){
  const publish=(action,extra)=>adminRpc(request,'publish_exam_archive',{operation_id,changes,action,...extra})
  const prepared=await publish('prepare')
  if(prepared.journal)return ()=>prepared
  const candidate=prepared.input?compileBank(prepared.input):null
  const payload={expected:prepared.expected,candidate}
  await publish('validate',payload)
  return ()=>publish('apply',payload)
}

export async function bankStatus(request,retry=false){
  const read=()=>adminRpc(request,'publish_exam_archive',{action:'status'})
  let status=await read()
  if(retry&&(!status||status.pending||status.revision!==status.current)){
    const bank=compileBank(await adminRpc(request,'manage_exam_bank',{bank:null}))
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
  const bank=compileBank(input)
  console.log('Candidate bank',bank.version,bank.items.length)
  if(process.argv[2]==='--install'){
    const result=await rpc({bank})
    if(result!==bank.version)throw Error('Unexpected bank version')
    console.log('Installed for future papers only.')
  }
}
